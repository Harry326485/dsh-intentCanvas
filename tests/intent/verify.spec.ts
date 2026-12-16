import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { IntentTag } from '../../src/intent/model'
import { IntentService } from '../../src/intent/service'
import {
  MAX_CORRECTIVE_REGENERATIONS,
  buildChecklist,
  buildCorrectivePrompt,
  createMockVisionChecker,
  parseVerdicts,
  verifyAndMaybeRegenerate,
  type ImageRef,
  type MockImageDescriptor,
} from '../../src/intent/verify'

let seq = 0
function tag(partial: Partial<IntentTag> & { label: string; phrase: string; category: IntentTag['category'] }): IntentTag {
  seq += 1
  return {
    id: `tag-${seq}`,
    scope: 'style',
    priority: 'normal',
    locked: false,
    origin: 'user',
    updatedAt: seq,
    ...partial,
  }
}

/**
 * The round-4 state of the recorded four-round series: the fox was replaced
 * by an owl, then by a rabbit; watercolor and palette are locked; the
 * moonlight override was one-shot and is gone; daylight is back.
 */
function roundFourTags(): IntentTag[] {
  seq = 0
  return [
    tag({ label: '水彩', phrase: 'watercolor painting with visible paper texture', category: 'style', locked: true }),
    tag({ label: '低饱和暖色', phrase: 'low-saturation warm color palette', category: 'color', locked: true }),
    tag({ label: '柔和光线', phrase: 'soft diffused daylight', category: 'lighting' }),
    tag({ label: '无文字', phrase: 'no text, no letters, no captions, no watermark', category: 'detail' }),
    tag({ label: '兔子', phrase: 'one rabbit', category: 'subject', scope: 'scene' }),
    tag({ label: '蘑菇旁', phrase: 'beside a mushroom', category: 'scene', scope: 'scene' }),
  ]
}

const REPLACED = [
  { label: '狐狸', phrase: 'one fox' },
  { label: '猫头鹰', phrase: 'one owl' },
]

/** A descriptor of a correct round-4 image. */
const GOOD_IMAGE: MockImageDescriptor = {
  present: [
    'watercolor painting with visible paper texture',
    'low-saturation warm color palette',
    'soft diffused daylight',
    'one rabbit',
    'beside a mushroom',
  ],
}

describe('buildChecklist', () => {
  it('derives presence, absence, lighting, style and hard items from the series state', () => {
    const checklist = buildChecklist({ tags: roundFourTags(), replacedSubjects: REPLACED })
    const byKind = (kind: string) => checklist.filter(item => item.kind === kind)

    expect(byKind('subject-present').map(item => item.phrase)).toEqual(['one rabbit'])
    expect(byKind('subject-absent').map(item => item.phrase)).toEqual(expect.arrayContaining(['one fox', 'one owl']))
    expect(byKind('scene').map(item => item.phrase)).toEqual(['beside a mushroom'])
    expect(byKind('lighting').map(item => item.phrase)).toEqual(['soft diffused daylight'])
    // Locked style constraints are always checked.
    const style = byKind('style')
    expect(style.map(item => item.phrase)).toEqual(expect.arrayContaining([
      'watercolor painting with visible paper texture',
      'low-saturation warm color palette',
    ]))
    expect(style.every(item => item.locked)).toBe(true)
    expect(byKind('no-text')).toHaveLength(1)
    expect(byKind('single-image')).toHaveLength(1)
    // Every item carries a bilingual description and unique id.
    expect(new Set(checklist.map(item => item.id)).size).toBe(checklist.length)
    for (const item of checklist) {
      expect(item.description.zh.length).toBeGreaterThan(0)
      expect(item.description.en.length).toBeGreaterThan(0)
    }
  })

  it('marks a scene-scope lighting override as one-shot', () => {
    const tags = [
      ...roundFourTags().filter(item => item.category !== 'subject' && item.category !== 'scene'),
      tag({ label: '猫头鹰', phrase: 'one owl', category: 'subject', scope: 'scene' }),
      tag({ label: '月夜', phrase: 'moonlight', category: 'lighting', scope: 'scene' }),
    ]
    const checklist = buildChecklist({ tags, replacedSubjects: [REPLACED[0]!] })
    const moon = checklist.find(item => item.kind === 'lighting' && item.phrase === 'moonlight')
    expect(moon?.oneShot).toBe(true)
    const daylight = checklist.find(item => item.kind === 'lighting' && item.phrase === 'soft diffused daylight')
    expect(daylight?.oneShot).toBe(false)
  })

  it('turns an explicit exclusion tag into an absence item', () => {
    const tags = [...roundFourTags(), tag({ label: '不要鸟', phrase: 'no birds', category: 'detail', scope: 'scene' })]
    const checklist = buildChecklist({ tags })
    expect(checklist.some(item => item.kind === 'subject-absent' && item.phrase === 'no birds')).toBe(true)
  })
})

describe('parseVerdicts', () => {
  const checklist = buildChecklist({ tags: roundFourTags(), replacedSubjects: REPLACED })

  it('parses a JSON string payload and fills unreported items with unsure', () => {
    const first = checklist[0]!
    const verdicts = parseVerdicts(JSON.stringify({ results: [{ itemId: first.id, status: 'pass', evidence: 'ok' }] }), checklist)
    expect(verdicts).toHaveLength(checklist.length)
    expect(verdicts[0]).toEqual({ itemId: first.id, status: 'pass', evidence: 'ok' })
    expect(verdicts.slice(1).every(verdict => verdict.status === 'unsure')).toBe(true)
  })

  it('drops unknown ids and keeps the first duplicate', () => {
    const first = checklist[0]!
    const verdicts = parseVerdicts({
      results: [
        { itemId: 'check-nope', status: 'fail' },
        { id: first.id, verdict: 'failed', evidence: 'bad' },
        { itemId: first.id, status: 'pass' },
      ],
    }, checklist)
    expect(verdicts[0]).toEqual({ itemId: first.id, status: 'fail', evidence: 'bad' })
    expect(verdicts.every(verdict => verdict.itemId !== 'check-nope')).toBe(true)
  })

  it('never throws on garbage input', () => {
    for (const raw of ['not json', 42, null, undefined, { results: 'nope' }, [null, 'x']]) {
      const verdicts = parseVerdicts(raw, checklist)
      expect(verdicts).toHaveLength(checklist.length)
      expect(verdicts.every(verdict => verdict.status === 'unsure')).toBe(true)
    }
  })
})

describe('buildCorrectivePrompt', () => {
  it('names only the failed items on top of the untouched compiled prompt', () => {
    const checklist = buildChecklist({ tags: roundFourTags(), replacedSubjects: REPLACED })
    const fox = checklist.find(item => item.phrase === 'one fox')!
    const corrective = buildCorrectivePrompt('COMPILED PROMPT', [fox])
    expect(corrective.startsWith('COMPILED PROMPT')).toBe(true)
    const block = corrective.split('[Corrective regeneration')[1]!
    expect(block).toContain('one fox')
    expect(block).toContain('Remove completely')
    expect(block).not.toContain('watercolor')
    expect(block).not.toContain('one rabbit')
  })
})

describe('verifyAndMaybeRegenerate', () => {
  const checklist = buildChecklist({ tags: roundFourTags(), replacedSubjects: REPLACED })
  const compiledPrompt = 'COMPILED PROMPT'

  function checkerByImage(map: Record<string, MockImageDescriptor>) {
    return createMockVisionChecker((image: ImageRef) => map[image.attachmentId ?? ''] ?? GOOD_IMAGE)
  }

  it('delivers without regeneration when everything passes', async () => {
    const regenerate = vi.fn(async () => ({ attachmentId: 'img-2' }))
    const { image, record } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'img-1' },
      compiledPrompt,
      checklist,
      check: checkerByImage({ 'img-1': GOOD_IMAGE }),
      regenerate,
    })
    expect(image.attachmentId).toBe('img-1')
    expect(record.outcome).toBe('delivered')
    expect(record.regenerations).toBe(0)
    expect(record.unmetItemIds).toEqual([])
    expect(regenerate).not.toHaveBeenCalled()
  })

  it('regenerates exactly once when the replaced fox leaks back in, then delivers clean', async () => {
    const leaky: MockImageDescriptor = { present: [...GOOD_IMAGE.present, 'one fox'] }
    const regenerate = vi.fn(async (_prompt: string) => ({ attachmentId: 'img-2' }))
    const { image, record } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'img-1' },
      compiledPrompt,
      checklist,
      check: checkerByImage({ 'img-1': leaky, 'img-2': GOOD_IMAGE }),
      regenerate,
    })
    expect(regenerate).toHaveBeenCalledTimes(MAX_CORRECTIVE_REGENERATIONS)
    const correctivePrompt = regenerate.mock.calls[0]![0]
    expect(correctivePrompt).toContain('one fox')
    expect(image.attachmentId).toBe('img-2')
    expect(record.outcome).toBe('delivered-after-regeneration')
    expect(record.unmetItemIds).toEqual([])
    expect(record.rounds).toHaveLength(2)
  })

  it('delivers with explicit unmet items when the regeneration still fails', async () => {
    const leaky: MockImageDescriptor = { present: [...GOOD_IMAGE.present, 'one fox'], hasText: true }
    const regenerate = vi.fn(async () => ({ attachmentId: 'img-2' }))
    const { record } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'img-1' },
      compiledPrompt,
      checklist,
      check: checkerByImage({ 'img-1': leaky, 'img-2': leaky }),
      regenerate,
    })
    expect(regenerate).toHaveBeenCalledTimes(1)
    expect(record.outcome).toBe('delivered-with-unmet')
    expect(record.unmetItemIds).toEqual(expect.arrayContaining([
      checklist.find(item => item.phrase === 'one fox')!.id,
      checklist.find(item => item.kind === 'no-text')!.id,
    ]))
  })

  it('never regenerates on unsure alone, but surfaces the unsure items', async () => {
    const regenerate = vi.fn(async () => ({ attachmentId: 'img-2' }))
    const { record } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'img-1' },
      compiledPrompt,
      checklist,
      check: async () => ({ results: [] }),
      regenerate,
    })
    expect(regenerate).not.toHaveBeenCalled()
    expect(record.outcome).toBe('delivered')
    expect(record.unsureItemIds).toHaveLength(checklist.length)
  })

  it('degrades a throwing checker to unsure instead of failing generation', async () => {
    const regenerate = vi.fn(async () => ({ attachmentId: 'img-2' }))
    const { record } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'img-1' },
      compiledPrompt,
      checklist,
      check: async () => { throw new Error('vision provider down') },
      regenerate,
    })
    expect(record.outcome).toBe('delivered')
    expect(record.unsureItemIds).toHaveLength(checklist.length)
    expect(regenerate).not.toHaveBeenCalled()
  })
})

describe('service integration', () => {
  it('stores the verification record on the prompt revision and it survives reload', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-verify-'))
    let clock = 5_000
    let counter = 0
    const service = new IntentService({ home, now: () => (clock += 10), id: () => `tag-${String(++counter)}` })
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    const { record } = await service.compile('s1', '一只狐狸')
    const checklist = buildChecklist({ tags: record.tags })
    const { record: verification } = await verifyAndMaybeRegenerate({
      image: { attachmentId: 'att-1' },
      compiledPrompt: record.prompt,
      checklist,
      check: createMockVisionChecker({ present: ['watercolor'] }),
      regenerate: async () => ({ attachmentId: 'att-2' }),
    })
    // The mock descriptor lacks the subject, so this exercises a real record
    // shape; what matters here is persistence, not the verdict itself.
    await service.attachVerification('s1', record.revision, verification)
    service.invalidate('s1')
    const reloaded = await service.snapshot('s1')
    const stored = reloaded.prompts.find(candidate => candidate.revision === record.revision)
    expect(stored?.verification?.outcome).toBe(verification.outcome)
    expect(stored?.verification?.rounds.length).toBe(verification.rounds.length)
  })
})
