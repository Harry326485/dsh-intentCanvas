import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../../src/index.js'

async function harness() {
  vi.stubEnv('DSH_HOME', await mkdtemp(join(tmpdir(), 'intent-generation-')))
  const tools: any[] = []
  const attachment = { attachmentId: 'sha256:test-image', mediaType: 'image/png', bytes: 8, width: 1, height: 1 }
  const ctx = {
    tools: { register: (tool: unknown) => tools.push(tool) },
    effect: (setup: () => unknown) => setup(),
    inject: () => {},
    credentials: { resolve: vi.fn() },
    attachments: {
      imageLimits: { maxImageBytes: 10 * 1024 * 1024, mediaTypes: ['image/png'] },
      saveImage: vi.fn(async () => attachment),
      readImage: vi.fn(async () => ({ ref: attachment, data: new Uint8Array([137, 80, 78, 71]) })),
    },
    logger: { warn: vi.fn() },
  }
  apply(ctx as never, { provider: 'mock', saveToWorkspace: false })
  const exec = { signal: new AbortController().signal, agent: {
    id: 'study-session', session: { header: {}, deriveMessages: () => [{ source: { kind: 'user' }, content: [{ type: 'image', attachment }] }] },
  } }
  return {
    ctx, exec,
    call: (name: string, args: Record<string, unknown>, execution = exec) => tools.find(tool => tool.name === name).execute(args, execution),
  }
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('registered image tool admission', () => {
  it('rejects uncompiled prompts and missing sessions before provider work', async () => {
    const h = await harness()
    for (const name of ['generate_image', 'edit_image']) {
      await expect(h.call(name, { prompt: 'a fox' })).rejects.toThrow('compile_intent_prompt')
    }
    await expect(h.call('generate_image', { prompt: 'a fox' }, { signal: h.exec.signal } as never)).rejects.toThrow('session')
    expect(h.ctx.attachments.saveImage).not.toHaveBeenCalled()
    expect(h.ctx.attachments.readImage).not.toHaveBeenCalled()
    expect(h.ctx.credentials.resolve).not.toHaveBeenCalled()
  })

  it('refuses agent unlocking and subsequent edits without changing the tag', async () => {
    const h = await harness()
    await h.call('intent_tags', { action: 'add', label: '水彩', phrase: 'watercolor', locked: true })
    const read = await h.call('intent_tags', { action: 'read' })
    const tagId = read.tags[0].id
    expect(await h.call('intent_tags', { action: 'setLocked', tagId, locked: false })).toMatchObject({ changed: false })
    expect(await h.call('intent_tags', { action: 'update', tagId, phrase: 'oil painting' })).toMatchObject({ changed: false })
    expect((await h.call('intent_tags', { action: 'read' })).tags[0]).toMatchObject({ locked: true, phrase: 'watercolor' })
  })

  it('blocks a locked contradiction without recording or generating a revision', async () => {
    const h = await harness()
    await h.call('intent_tags', { action: 'add', label: '水彩', phrase: 'watercolor', locked: true })
    await expect(h.call('compile_intent_prompt', { request: '不要水彩' })).rejects.toThrow('locked')
    expect(h.ctx.attachments.saveImage).not.toHaveBeenCalled()
    expect((await h.call('compile_intent_prompt', { request: 'a fox' })).revision).toBe(1)
  })

  it('rejects altered, cross-session and stale prompts', async () => {
    const h = await harness()
    const first = await h.call('compile_intent_prompt', { request: 'a fox' })
    await expect(h.call('generate_image', { prompt: first.prompt + ' edited' })).rejects.toThrow('uncompiled')
    await expect(h.call('generate_image', { prompt: first.prompt }, { ...h.exec, agent: { ...h.exec.agent, id: 'other-session' } })).rejects.toThrow('uncompiled')
    await h.call('intent_tags', { action: 'add', label: '水彩' })
    await expect(h.call('generate_image', { prompt: first.prompt })).rejects.toThrow('stale')
    const next = await h.call('compile_intent_prompt', { request: 'a fox' })
    expect(await h.call('generate_image', { prompt: next.prompt })).toMatchObject({ intent: { revision: next.revision, tagVersion: next.tagVersion } })
    expect(h.ctx.attachments.saveImage).toHaveBeenCalledTimes(1)
  })

  it('preflights every batch prompt before generating the first image', async () => {
    const h = await harness()
    const valid = await h.call('compile_intent_prompt', { request: 'a fox' })
    await expect(h.call('generate_images', { prompts: [valid.prompt, 'not compiled'] })).rejects.toThrow('uncompiled')
    expect(h.ctx.attachments.saveImage).not.toHaveBeenCalled()
  })

  it('accepts precompiled batch snapshots and consumes one-image tags after success', async () => {
    const h = await harness()
    await h.call('intent_tags', { action: 'add', label: '狐狸', phrase: 'fox', scope: 'scene', category: 'subject' })
    const a = await h.call('compile_intent_prompt', { request: 'first' })
    const b = await h.call('compile_intent_prompt', { request: 'second' })
    const result = await h.call('generate_images', { prompts: [a.prompt, b.prompt] })
    expect(result.failures).toEqual([])
    expect(result.images.map((image: any) => image.intent.revision)).toEqual([a.revision, b.revision])
    expect((await h.call('intent_tags', { action: 'read' })).tags).toEqual([])
  })

  it('records editing provenance and clears successful one-image constraints', async () => {
    const h = await harness()
    await h.call('intent_tags', { action: 'add', label: '月光', phrase: 'moonlight', category: 'lighting', scope: 'scene' })
    const compiled = await h.call('compile_intent_prompt', { request: 'change lighting' })
    expect(await h.call('edit_image', { prompt: compiled.prompt })).toMatchObject({ intent: { revision: compiled.revision } })
    expect((await h.call('intent_tags', { action: 'read' })).tags).toEqual([])
  })

  it('keeps one-image tags and allows retry after a provider failure', async () => {
    const h = await harness()
    await h.call('intent_tags', { action: 'add', label: '狐狸', scope: 'scene' })
    const compiled = await h.call('compile_intent_prompt', { request: 'a fox' })
    h.ctx.attachments.saveImage.mockRejectedValueOnce(new Error('provider failed'))
    await expect(h.call('generate_image', { prompt: compiled.prompt })).rejects.toThrow('provider failed')
    expect((await h.call('intent_tags', { action: 'read' })).tags).toHaveLength(1)
    await h.call('generate_image', { prompt: compiled.prompt })
    expect((await h.call('intent_tags', { action: 'read' })).tags).toHaveLength(0)
  })

  it('supports batch addMany and Visual Style Anchor pinning with lock protection', async () => {
    const h = await harness()
    const batch = await h.call('intent_tags', {
      action: 'addMany',
      tags: [
        { label: '浮世绘版画', phrase: '1970s Japanese woodblock risograph print', category: 'style', scope: 'style', locked: true },
        { label: '三色限制', phrase: 'strict 3-color indigo, vermilion, ivory palette', category: 'color', scope: 'style', locked: true },
        { label: '亚索', phrase: 'Yasuo swordsman', category: 'subject', scope: 'scene' },
      ],
    })
    expect(batch.changed).toBe(true)
    expect(batch.tags).toHaveLength(3)

    const pinned = await h.call('intent_tags', {
      action: 'setStyleAnchor',
      attachmentId: 'sha256:test-image',
      label: 'Edition 01 — Yasuo',
      dimensions: ['style', 'palette', 'layout', 'typography'],
      locked: true,
    })
    expect(pinned.changed).toBe(true)
    expect(pinned.styleAnchor).toMatchObject({
      attachmentId: 'sha256:test-image',
      label: 'Edition 01 — Yasuo',
      locked: true,
    })
    // Agent cannot clear a locked style anchor.
    const cleared = await h.call('intent_tags', { action: 'clearStyleAnchor' })
    expect(cleared.changed).toBe(false)
    expect(cleared.styleAnchor?.attachmentId).toBe('sha256:test-image')

    // Compiled prompt includes the visual style anchor subject-decoupling block.
    const compiled = await h.call('compile_intent_prompt', { request: 'Ahri nine-tailed fox' })
    expect(compiled.prompt).toContain('Visual style anchor')
    expect(compiled.prompt).toContain('SUBJECT DECOUPLING')
  })
})
