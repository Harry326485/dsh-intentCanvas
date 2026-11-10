import { createServer } from 'node:http'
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
    const response = await fetch(`http://127.0.0.1:${String(port)}${INTENT_ROUTE}${options.query ?? ''}`, {
      method: options.method ?? 'GET',
      ...(options.body === undefined ? {} : {
        headers: { 'content-type': 'application/json', ...(options.origin === undefined ? {} : { origin: options.origin }) },
        body: JSON.stringify(options.body),
      }),
    })
    const text = await response.text()
    return { status: response.status, body: JSON.parse(text) as Record<string, unknown> }
  } finally {
    await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  }
}

describe('intent route', () => {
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
