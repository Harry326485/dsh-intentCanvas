import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { IntentService } from '../../src/intent/service'
import { IntentStore } from '../../src/intent/store'
import { emptyDocument } from '../../src/intent/model'

/** A service with a deterministic clock and ids, writing to a fresh directory. */
async function freshService(): Promise<{ service: IntentService; home: string }> {
  const home = await mkdtemp(join(tmpdir(), 'intent-service-'))
  let clock = 1_000
  let counter = 0
  const service = new IntentService({
    home,
    now: () => (clock += 10),
    id: () => `tag-${String(++counter)}`,
  })
  return { service, home }
}

describe('compile and record', () => {
  it('records a prompt revision with the tag snapshot', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    const { compiled, record } = await service.compile('s1', '一只狐狸')
    expect(compiled.revision).toBe(1)
    expect(record.prompt).toContain('watercolor')
    expect(record.prompt).toContain('一只狐狸')
    expect(record.tags).toHaveLength(1)
    expect(record.tagVersion).toBe(compiled.tagVersion)
  })

  it('increments the revision on every compilation', async () => {
    const { service } = await freshService()
    const first = await service.compile('s1', 'one')
    const second = await service.compile('s1', 'two')
    expect(first.compiled.revision).toBe(1)
    expect(second.compiled.revision).toBe(2)
    const snapshot = await service.snapshot('s1')
    expect(snapshot.prompts.map(record => record.revision)).toEqual([1, 2])
  })

  it('links attachments to the revision that produced them', async () => {
    const { service } = await freshService()
    const { compiled } = await service.compile('s1', 'a cat')
    await service.attachPromptImages('s1', compiled.revision, ['att-1', 'att-2'])
    await service.attachPromptImages('s1', compiled.revision, ['att-2', 'att-3'])
    const snapshot = await service.snapshot('s1')
    expect(snapshot.prompts[0]?.attachmentIds).toEqual(['att-1', 'att-2', 'att-3'])
  })
})

describe('multi-turn series generation', () => {
  it('uses temporary lighting for one picture and restores the durable default', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '柔和光线', phrase: 'soft lighting', category: 'lighting' } })
    await service.mutate('s1', { kind: 'add', draft: { label: '月夜', phrase: 'moonlight', category: 'lighting', scope: 'scene' } })
    const night = await service.compile('s1', 'a fox')
    expect(night.compiled.prompt).toContain('moonlight')
    expect(night.compiled.prompt).not.toContain('soft lighting')
    expect(night.compiled.tagIds).toEqual(['tag-2'])
    // Compilation and an empty result must not expire scene constraints.
    await service.attachPromptImages('s1', night.record.revision, [])
    expect((await service.snapshot('s1')).tags).toHaveLength(2)
    await service.attachPromptImages('s1', night.record.revision, ['night-image'])
    const next = await service.compile('s1', 'an owl')
    expect(next.compiled.prompt).toContain('soft lighting')
    expect(next.compiled.prompt).not.toContain('moonlight')
    expect((await service.snapshot('s1')).prompts[0]?.prompt).toContain('moonlight')
  })

  it('does not delete a scene tag edited while generation is in flight', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '狐狸', phrase: 'fox', scope: 'scene' } })
    const first = await service.compile('s1', 'first')
    await service.mutate('s1', { kind: 'update', tagId: 'tag-1', patch: { label: '猫头鹰', phrase: 'owl' } })
    await service.attachPromptImages('s1', first.record.revision, ['fox-image'])
    expect((await service.snapshot('s1')).tags[0]?.phrase).toBe('owl')
  })

  it('keeps locked scene tags after success', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '狐狸', scope: 'scene', locked: true } })
    const first = await service.compile('s1', 'first')
    await service.attachPromptImages('s1', first.record.revision, ['fox-image'])
    expect((await service.snapshot('s1')).tags).toHaveLength(1)
  })

  it('blocks temporary overrides of locked defaults while leaving the panel readable', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '柔和光线', category: 'lighting', locked: true } })
    await service.mutate('s1', { kind: 'add', draft: { label: '月夜', category: 'lighting', scope: 'scene' } })
    await expect(service.compile('s1', 'a fox')).rejects.toThrow('locked')
    expect((await service.snapshot('s1')).tags).toHaveLength(2)
    expect((await service.snapshot('s1')).preview).toContain('conflicts')
    expect(service.cachedSnapshot('s1')?.tags).toHaveLength(2)
  })
  it('keeps the style identity across different subjects', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor painting', category: 'style' } })
    await service.mutate('s1', { kind: 'add', draft: { label: '莫兰迪配色', phrase: 'muted Morandi palette', category: 'color' } })
    await service.mutate('s1', { kind: 'setLocked', tagId: 'tag-1', locked: true })

    const fox = await service.compile('s1', '一只狐狸')
    const cat = await service.compile('s1', '一只猫')
    const owl = await service.compile('s1', '一只猫头鹰')

    for (const turn of [fox, cat, owl]) {
      expect(turn.compiled.prompt).toContain('watercolor painting')
      expect(turn.compiled.prompt).toContain('muted Morandi palette')
      expect(turn.compiled.lockedTagIds).toEqual(['tag-1'])
    }
    // Only the user request differs between turns.
    expect(fox.compiled.prompt).toContain('一只狐狸')
    expect(cat.compiled.prompt).toContain('一只猫')
    expect(owl.compiled.prompt).toContain('一只猫头鹰')
  })

  it('reflects a tag edit in the next prompt without touching earlier records', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    await service.compile('s1', 'first')
    await service.mutate('s1', { kind: 'update', tagId: 'tag-1', patch: { phrase: 'loose watercolor wash' } })
    const second = await service.compile('s1', 'second')

    const snapshot = await service.snapshot('s1')
    expect(snapshot.prompts[0]?.prompt).toContain('watercolor')
    expect(snapshot.prompts[0]?.prompt).not.toContain('loose watercolor wash')
    expect(second.compiled.prompt).toContain('loose watercolor wash')
    // The tag version moved, proving the record points at the older snapshot.
    expect(snapshot.prompts[1]?.tagVersion).toBeGreaterThan(snapshot.prompts[0]?.tagVersion ?? 0)
  })

  it('drops a removed tag from later prompts but keeps it in history', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    await service.compile('s1', 'with tag')
    await service.mutate('s1', { kind: 'remove', tagId: 'tag-1' })
    const after = await service.compile('s1', 'without tag')
    expect(after.compiled.prompt).not.toContain('watercolor')
    expect((await service.snapshot('s1')).prompts[0]?.prompt).toContain('watercolor')
  })

  it('refuses an agent edit on a locked tag mid-series', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    await service.mutate('s1', { kind: 'setLocked', tagId: 'tag-1', locked: true })
    const refused = await service.mutate('s1', { kind: 'update', tagId: 'tag-1', patch: { phrase: 'oil' } })
    expect(refused.result.changed).toBe(false)
    const compiled = await service.compile('s1', 'next')
    expect(compiled.compiled.prompt).toContain('watercolor')
  })
})

describe('clarification', () => {
  it('asks about style when nothing is established', async () => {
    const { service } = await freshService()
    const decision = await service.clarify('s1', '画一只狐狸', 'zh')
    expect(decision.shouldAsk).toBe(true)
    expect(decision.questions[0]?.category).toBe('style')
    expect(decision.questions[0]?.options.length).toBeGreaterThan(2)
  })

  it('asks one follow-up when only one style tag exists', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    const decision = await service.clarify('s1', '画一只狐狸', 'zh')
    expect(decision.shouldAsk).toBe(true)
    expect(decision.questions).toHaveLength(1)
    expect(decision.questions[0]?.category).not.toBe('style')
  })

  it('stops asking once the identity is specific', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    await service.mutate('s1', { kind: 'add', draft: { label: '暖色调', phrase: 'warm palette', category: 'color' } })
    const decision = await service.clarify('s1', '画一只狐狸', 'zh')
    expect(decision.shouldAsk).toBe(false)
  })

  it('never asks about a locked tag', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    await service.mutate('s1', { kind: 'setLocked', tagId: 'tag-1', locked: true })
    const decision = await service.clarify('s1', '画一只狐狸', 'zh')
    // A locked tag is a settled decision: the engine may still ask about a
    // different open category, but never re-asks the locked one.
    expect(decision.questions.every(question => question.category !== 'style')).toBe(true)
  })

  it('counts a locked tag toward the style identity', async () => {
    const { service } = await freshService()
    // One locked tag in the style category plus one more settled category is
    // enough identity: excluding locked tags would wrongly look like no style.
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style', locked: true } })
    await service.mutate('s1', { kind: 'add', draft: { label: '暖色调', phrase: 'warm palette', category: 'color' } })
    const decision = await service.clarify('s1', '画一只狐狸', 'zh')
    expect(decision.shouldAsk).toBe(false)
  })

  it('localizes the question', async () => {
    const { service } = await freshService()
    const zh = await service.clarify('s1', '狐狸', 'zh')
    const en = await service.clarify('s1', 'fox', 'en')
    expect(zh.questions[0]?.question).not.toBe(en.questions[0]?.question)
  })
})

describe('conflicts', () => {
  it('reports a blocked locked-tag contradiction', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', locked: true } })
    const conflicts = await service.conflicts('s1', '不要水彩')
    expect(conflicts[0]?.severity).toBe('block')
  })
})

describe('session isolation and persistence', () => {
  it('keeps two sessions independent', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: 'A' } })
    await service.mutate('s2', { kind: 'add', draft: { label: 'B' } })
    expect((await service.snapshot('s1')).tags.map(tag => tag.label)).toEqual(['A'])
    expect((await service.snapshot('s2')).tags.map(tag => tag.label)).toEqual(['B'])
  })

  it('survives a service restart', async () => {
    const { service, home } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    await service.compile('s1', 'a fox')

    const restarted = new IntentService({ home })
    const snapshot = await restarted.snapshot('s1')
    expect(snapshot.tags.map(tag => tag.label)).toEqual(['水彩'])
    expect(snapshot.prompts).toHaveLength(1)
  })

  it('does not leak the cached copy after invalidation', async () => {
    const { service, home } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: 'A' } })
    await new IntentStore(home).save('s1', emptyDocument())
    expect((await service.snapshot('s1')).tags).toHaveLength(1)
    service.invalidate('s1')
    expect((await service.snapshot('s1')).tags).toHaveLength(0)
  })

  it('caps prompt history', async () => {
    const { service } = await freshService()
    for (let index = 0; index < 120; index += 1) await service.compile('s1', `request ${String(index)}`)
    const snapshot = await service.snapshot('s1')
    expect(snapshot.prompts.length).toBe(100)
    // The newest revision survives the cap.
    expect(snapshot.prompts.at(-1)?.request).toBe('request 119')
  })

  it('exposes a synchronous cached snapshot for the prompt context', async () => {
    const { service } = await freshService()
    expect(service.cachedSnapshot('s1')).toBeUndefined()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    expect(service.cachedSnapshot('s1')?.tags).toHaveLength(1)
  })

  it('produces a preview with no request', async () => {
    const { service } = await freshService()
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } })
    const snapshot = await service.snapshot('s1')
    expect(snapshot.preview).toContain('watercolor')
    expect(snapshot.preview).not.toContain('[User request]')
  })
})

describe('suggestions', () => {
  it('extracts draft tags without mutating the document', async () => {
    const { service } = await freshService()
    const drafts = service.suggest('水彩狐狸，暖色调')
    expect(drafts.length).toBeGreaterThan(0)
    expect((await service.snapshot('s1')).tags).toHaveLength(0)
  })
})
