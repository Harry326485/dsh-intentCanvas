import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IntentTag } from '../../src/intent/model'
import { IntentService } from '../../src/intent/service'
import { validateDocument } from '../../src/intent/store'
import {
  buildChecklist,
  buildCorrectivePrompt,
  createUserReview,
  unmetItemsOf,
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

const checklist = () => buildChecklist({ tags: roundFourTags(), replacedSubjects: REPLACED })
const byPhrase = (items: ReturnType<typeof checklist>, phrase: string) => items.find(item => item.phrase === phrase)!

describe('buildChecklist', () => {
  it('derives presence, absence, lighting, style and hard items from the series state', () => {
    const items = checklist()
    const byKind = (kind: string) => items.filter(item => item.kind === kind)

    expect(byKind('subject-present').map(item => item.phrase)).toEqual(['one rabbit'])
    expect(byKind('subject-absent').map(item => item.phrase)).toEqual(expect.arrayContaining(['one fox', 'one owl']))
    expect(byKind('scene').map(item => item.phrase)).toEqual(['beside a mushroom'])
    expect(byKind('lighting').map(item => item.phrase)).toEqual(['soft diffused daylight'])
    // Locked style constraints are always on the user's checklist.
    const style = byKind('style')
    expect(style.map(item => item.phrase)).toEqual(expect.arrayContaining([
      'watercolor painting with visible paper texture',
      'low-saturation warm color palette',
    ]))
    expect(style.every(item => item.locked)).toBe(true)
    expect(byKind('no-text')).toHaveLength(1)
    expect(byKind('single-image')).toHaveLength(1)
    // Every item carries a bilingual description and unique id.
    expect(new Set(items.map(item => item.id)).size).toBe(items.length)
    for (const item of items) {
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
    const items = buildChecklist({ tags, replacedSubjects: [REPLACED[0]!] })
    const moon = items.find(item => item.kind === 'lighting' && item.phrase === 'moonlight')
    expect(moon?.oneShot).toBe(true)
    const daylight = items.find(item => item.kind === 'lighting' && item.phrase === 'soft diffused daylight')
    expect(daylight?.oneShot).toBe(false)
  })

  it('turns an explicit exclusion tag into an absence item', () => {
    const tags = [...roundFourTags(), tag({ label: '不要鸟', phrase: 'no birds', category: 'detail', scope: 'scene' })]
    const items = buildChecklist({ tags })
    expect(items.some(item => item.kind === 'subject-absent' && item.phrase === 'no birds')).toBe(true)
  })
})

describe('createUserReview', () => {
  it('keeps only the marks the user actually made and derives the unmet ids', () => {
    const items = checklist()
    const fox = byPhrase(items, 'one fox')
    const rabbit = byPhrase(items, 'one rabbit')
    const review = createUserReview({
      checklist: items,
      marks: [
        { itemId: fox.id, mark: 'unmet' },
        { itemId: rabbit.id, mark: 'met' },
      ],
      reviewedAt: 1_700_000_000_000,
    })
    expect(review.reviewedAt).toBe(1_700_000_000_000)
    expect(review.marks).toHaveLength(2)
    expect(review.unmetItemIds).toEqual([fox.id])
    // Everything the user never touched stays unmarked.
    const markedIds = new Set(review.marks.map(mark => mark.itemId))
    expect(items.filter(item => !markedIds.has(item.id)).length).toBe(items.length - 2)
    expect(unmetItemsOf(items, review).map(item => item.id)).toEqual([fox.id])
  })

  it('accepts an id-to-mark record and drops ids that are not on the checklist', () => {
    const items = checklist()
    const owl = byPhrase(items, 'one owl')
    const review = createUserReview({
      checklist: items,
      marks: { [owl.id]: 'unmet', 'check-not-a-real-item': 'unmet' },
      reviewedAt: 42,
    })
    expect(review.marks).toEqual([{ itemId: owl.id, mark: 'unmet' }])
    expect(review.unmetItemIds).toEqual([owl.id])
  })

  it('lets the last mark win when the user changes their mind before submitting', () => {
    const items = checklist()
    const fox = byPhrase(items, 'one fox')
    const review = createUserReview({
      checklist: items,
      marks: [
        { itemId: fox.id, mark: 'unmet' },
        { itemId: fox.id, mark: 'met' },
      ],
      reviewedAt: 7,
    })
    expect(review.marks).toEqual([{ itemId: fox.id, mark: 'met' }])
    expect(review.unmetItemIds).toEqual([])
  })
})

describe('buildCorrectivePrompt', () => {
  it('names only the items the user marked unmet, on top of the untouched compiled prompt', () => {
    const items = checklist()
    const fox = byPhrase(items, 'one fox')
    const rabbit = byPhrase(items, 'one rabbit')
    const review = createUserReview({
      checklist: items,
      marks: [
        { itemId: fox.id, mark: 'unmet' },
        { itemId: rabbit.id, mark: 'met' },
      ],
      reviewedAt: 1,
    })
    const corrective = buildCorrectivePrompt('COMPILED PROMPT', items, review.unmetItemIds)
    expect(corrective.startsWith('COMPILED PROMPT')).toBe(true)
    const block = corrective.split('[Corrective regeneration')[1]!
    expect(block).toContain('one fox')
    expect(block).toContain('Remove completely')
    // The met item and every unmarked item stay out of the corrective block.
    expect(block).not.toContain('one rabbit')
    expect(block).not.toContain('watercolor')
    expect(block).not.toContain('one owl')
  })

  it('returns the compiled prompt unchanged when the user marked nothing unmet', () => {
    const items = checklist()
    const rabbit = byPhrase(items, 'one rabbit')
    const review = createUserReview({
      checklist: items,
      marks: [{ itemId: rabbit.id, mark: 'met' }],
      reviewedAt: 1,
    })
    expect(buildCorrectivePrompt('COMPILED PROMPT', items, review.unmetItemIds)).toBe('COMPILED PROMPT')
    expect(buildCorrectivePrompt('COMPILED PROMPT', items, [])).toBe('COMPILED PROMPT')
  })

  it('ignores unmet ids that are not on the checklist', () => {
    const items = checklist()
    expect(buildCorrectivePrompt('COMPILED PROMPT', items, ['check-ghost'])).toBe('COMPILED PROMPT')
  })
})

describe('service integration', () => {
  it('stores the user review on the prompt revision and it survives reload', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-review-'))
    let clock = 5_000
    let counter = 0
    const service = new IntentService({ home, now: () => (clock += 10), id: () => `tag-${String(++counter)}` })
    await service.mutate('s1', { kind: 'add', draft: { label: '水彩', phrase: 'watercolor', category: 'style' } })
    const { record } = await service.compile('s1', '一只狐狸')
    const items = buildChecklist({ tags: record.tags })
    const styleItem = items.find(item => item.kind === 'style')!
    const review = createUserReview({
      checklist: items,
      marks: [{ itemId: styleItem.id, mark: 'unmet' }],
      reviewedAt: 9_999,
    })
    await service.recordReview('s1', record.revision, review)
    service.invalidate('s1')
    const reloaded = await service.snapshot('s1')
    const stored = reloaded.prompts.find(candidate => candidate.revision === record.revision)
    expect(stored?.review?.reviewedAt).toBe(9_999)
    expect(stored?.review?.marks).toEqual([{ itemId: styleItem.id, mark: 'unmet' }])
    expect(stored?.review?.unmetItemIds).toEqual([styleItem.id])
    expect(stored?.review?.checklist.map(item => item.id)).toEqual(items.map(item => item.id))
  })

  it('drops malformed marks and unknown items when a stored review is reloaded', () => {
    const items = checklist()
    const fox = byPhrase(items, 'one fox')
    const document = validateDocument({
      schemaVersion: 1,
      version: 1,
      tags: [],
      prompts: [{
        revision: 1,
        prompt: 'p',
        tagVersion: 1,
        tagIds: [],
        lockedTagIds: [],
        tags: [],
        request: '',
        createdAt: 1,
        review: {
          checklist: items,
          marks: [
            { itemId: fox.id, mark: 'unmet' },
            { itemId: fox.id, mark: 'maybe' },
            { itemId: 'check-ghost', mark: 'unmet' },
          ],
          reviewedAt: 5,
        },
      }],
      nextRevision: 2,
      changes: [],
    })
    const stored = document.prompts[0]
    expect(stored?.review?.marks).toEqual([{ itemId: fox.id, mark: 'unmet' }])
    expect(stored?.review?.unmetItemIds).toEqual([fox.id])
  })

  it('loads a legacy record with a model-graded verification field without crashing or adopting it', () => {
    const document = validateDocument({
      schemaVersion: 1,
      version: 1,
      tags: [],
      prompts: [{
        revision: 1,
        prompt: 'p',
        tagVersion: 1,
        tagIds: [],
        lockedTagIds: [],
        tags: [],
        request: '',
        createdAt: 1,
        // Shape written by the short-lived model-verification design.
        verification: {
          checklist: [],
          rounds: [{ image: { attachmentId: 'att-1' }, verdicts: [{ itemId: 'x', status: 'fail', evidence: 'model said so' }] }],
          regenerations: 1,
          unmetItemIds: ['x'],
          unsureItemIds: [],
          outcome: 'delivered-with-unmet',
        },
      }],
      nextRevision: 2,
      changes: [],
    })
    const stored = document.prompts[0]
    expect(stored).toBeDefined()
    expect(stored?.review).toBeUndefined()
    expect(stored).not.toHaveProperty('verification')
  })
})
