import { createServer, request } from 'node:http'
import { describe, expect, it } from 'vitest'
import { INTENT_ROUTE, parseMutation, serveIntent } from '../../src/intent/route'
import { IntentService } from '../../src/intent/service'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function service(): Promise<IntentService> {
  const home = await mkdtemp(join(tmpdir(), 'intent-route-'))
  return new IntentService({ home })
}

/** Run one request against the route and return status plus parsed body. */
async function call(
  svc: IntentService,
  options: { method?: string; query?: string; body?: unknown; origin?: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = createServer((req, res) => {
    void serveIntent(req, res, { service: svc })
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  try {
    // OS-assigned ports can be on fetch's forbidden-port list. The route test
    // uses HTTP directly so a random port does not cause unrelated failures.
    return await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port,
        path: `${INTENT_ROUTE}${options.query ?? ''}`,
        method: options.method ?? 'GET',
        headers: { 'content-type': 'application/json', ...(options.origin === undefined ? {} : { origin: options.origin }) },
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(Buffer.from(chunk)))
        response.on('error', reject)
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
          } catch (error) { reject(error) }
        })
      })
      req.on('error', reject)
      req.end(options.body === undefined ? undefined : JSON.stringify(options.body))
    })
  } finally {
    await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  }
}

describe('intent route', () => {
  it('lets the panel explicitly unlock a tag, then edit it without force', async () => {
    const svc = await service()
    await svc.mutate('s1', { kind: 'add', draft: { label: '水彩', locked: true } })
    const tagId = (await svc.snapshot('s1')).tags[0]!.id
    const unlock = await call(svc, { method: 'POST', query: '?action=mutate&session=s1', body: { kind: 'setLocked', tagId, locked: false } })
    expect(unlock.body.changed).toBe(true)
    const edit = await call(svc, { method: 'POST', query: '?action=mutate&session=s1', body: { kind: 'update', tagId, patch: { label: '油画' } } })
    expect(edit.body.changed).toBe(true)
    expect((await svc.snapshot('s1')).tags[0]).toMatchObject({ label: '油画', locked: false })
  })
  it('rejects a request without a session', async () => {
    const svc = await service()
    const result = await call(svc, { query: '?action=snapshot' })
    expect(result.status).toBe(400)
    expect(result.body.error).toBe('no-session')
  })

  it('returns a snapshot for a session', async () => {
    const svc = await service()
    await svc.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    const result = await call(svc, { query: '?action=snapshot&session=s1' })
    expect(result.status).toBe(200)
    expect(result.body.version).toBe(1)
    expect((result.body.tags as unknown[]).length).toBe(1)
    expect(String(result.body.preview)).toContain('watercolor')
  })

  it('applies an add mutation', async () => {
    const svc = await service()
    const result = await call(svc, {
      method: 'POST',
      query: '?action=mutate&session=s1',
      body: { kind: 'add', draft: { label: '莫兰迪配色', phrase: 'muted palette', category: 'color' } },
    })
    expect(result.status).toBe(200)
    expect(result.body.changed).toBe(true)
    expect((result.body.tags as unknown[]).length).toBe(1)
  })

  it('reports a refusal with a reason', async () => {
    const svc = await service()
    await svc.mutate('s1', { kind: 'add', draft: { label: '水彩', locked: true } })
    const tags = (await svc.snapshot('s1')).tags
    const result = await call(svc, {
      method: 'POST',
      query: '?action=mutate&session=s1',
      body: { kind: 'remove', tagId: tags[0]?.id },
    })
    expect(result.status).toBe(200)
    expect(result.body.changed).toBe(false)
    expect(String(result.body.reason)).toContain('locked')
  })

  it('honours force only when the caller is the panel', async () => {
    const svc = await service()
    await svc.mutate('s1', { kind: 'add', draft: { label: '水彩', locked: true } })
    const tags = (await svc.snapshot('s1')).tags
    const result = await call(svc, {
      method: 'POST',
      query: '?action=mutate&session=s1',
      body: { kind: 'remove', tagId: tags[0]?.id, force: true },
    })
    expect(result.body.changed).toBe(true)
  })

  it('rejects an invalid mutation', async () => {
    const svc = await service()
    const result = await call(svc, { method: 'POST', query: '?action=mutate&session=s1', body: { kind: 'nope' } })
    expect(result.status).toBe(400)
    expect(result.body.error).toBe('invalid-mutation')
  })

  it('rejects a cross-origin mutation', async () => {
    const svc = await service()
    const result = await call(svc, {
      method: 'POST',
      query: '?action=mutate&session=s1',
      body: { kind: 'add', draft: { label: 'x' } },
      origin: 'http://evil.example',
    })
    expect(result.status).toBe(403)
  })

  it('rejects an unsupported method', async () => {
    const svc = await service()
    const result = await call(svc, { method: 'DELETE', query: '?action=mutate&session=s1' })
    expect(result.status).toBe(405)
  })
})

describe('mutation parsing', () => {
  it('accepts every mutation kind', () => {
    expect(parseMutation({ kind: 'add', draft: { label: 'x' } })).toBeDefined()
    expect(parseMutation({ kind: 'update', tagId: 'a', patch: { phrase: 'y' } })).toBeDefined()
    expect(parseMutation({ kind: 'remove', tagId: 'a' })).toBeDefined()
    expect(parseMutation({ kind: 'setLocked', tagId: 'a', locked: true })).toBeDefined()
    expect(parseMutation({
      kind: 'replaceAll',
      tags: [{ id: 'a', label: 'x', phrase: 'x', category: 'style', scope: 'style', priority: 'normal', locked: false }],
    })).toBeDefined()
  })

  it('rejects malformed input', () => {
    expect(parseMutation(undefined)).toBeUndefined()
    expect(parseMutation({ kind: 'add' })).toBeUndefined()
    expect(parseMutation({ kind: 'add', draft: { label: 5 } })).toBeUndefined()
    expect(parseMutation({ kind: 'add', draft: { label: 'x', category: 'nope' } })).toBeUndefined()
    expect(parseMutation({ kind: 'setLocked', tagId: 'a' })).toBeUndefined()
    expect(parseMutation({ kind: 'replaceAll', tags: [{ id: '', label: 'x' }] })).toBeUndefined()
  })
})
