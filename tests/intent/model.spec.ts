import { describe, expect, it } from 'vitest'
import {
  TAG_LIMITS,
  compilePrompt,
  detectConflicts,
  describeTags,
  emptyDocument,
  findDuplicate,
  groupTags,
  normalizeDraft,
  orderTags,
  type IntentTag,
} from '../../src/intent/model'

/** Build one tag with sensible defaults so tests state only what they mean. */
function tag(overrides: Partial<IntentTag> & { id: string }): IntentTag {
  return {
    label: overrides.id,
    phrase: overrides.id,
    category: 'style',
    scope: 'style',
    priority: 'normal',
    locked: false,
    origin: 'user',
    updatedAt: 0,
    ...overrides,
  }
}

describe('tag normalization', () => {
  it('trims text and defaults the optional fields', () => {
    const result = normalizeDraft({ label: '  水彩  ' }, { id: 'a', now: 1, origin: 'user' })
    expect('tag' in result).toBe(true)
    if (!('tag' in result)) return
    expect(result.tag.label).toBe('水彩')
    expect(result.tag.phrase).toBe('水彩')
    expect(result.tag.category).toBe('detail')
    expect(result.tag.scope).toBe('style')
    expect(result.tag.priority).toBe('normal')
    expect(result.tag.locked).toBe(false)
  })

  it('rejects an empty label', () => {
    expect(normalizeDraft({ label: '   ' }, { id: 'a', now: 1, origin: 'user' })).toEqual({ error: 'Tag label must not be empty.' })
  })

  it('rejects an over-long label and phrase', () => {
    const longLabel = 'x'.repeat(TAG_LIMITS.maxLabelChars + 1)
    expect(normalizeDraft({ label: longLabel }, { id: 'a', now: 1, origin: 'user' })).toHaveProperty('error')
    const longPhrase = 'x'.repeat(TAG_LIMITS.maxPhraseChars + 1)
    expect(normalizeDraft({ label: 'ok', phrase: longPhrase }, { id: 'a', now: 1, origin: 'user' })).toHaveProperty('error')
  })

  it('rejects unknown categories, scopes, and priorities', () => {
    expect(normalizeDraft({ label: 'x', category: 'nope' as never }, { id: 'a', now: 1, origin: 'user' })).toHaveProperty('error')
    expect(normalizeDraft({ label: 'x', scope: 'nope' as never }, { id: 'a', now: 1, origin: 'user' })).toHaveProperty('error')
    expect(normalizeDraft({ label: 'x', priority: 'nope' as never }, { id: 'a', now: 1, origin: 'user' })).toHaveProperty('error')
  })
})

describe('duplicate detection', () => {
  const existing = [tag({ id: 'a', label: '水彩', phrase: 'watercolor painting' })]

  it('matches a label case-insensitively', () => {
    expect(findDuplicate(existing, { label: '水彩' })?.id).toBe('a')
  })

  it('matches a phrase against a label', () => {
    expect(findDuplicate(existing, { label: 'Watercolor Painting' })?.id).toBe('a')
  })

  it('does not match unrelated tags', () => {
    expect(findDuplicate(existing, { label: '油画' })).toBeUndefined()
  })
})

describe('tag ordering', () => {
  it('puts locked first, then style before scene, then priority', () => {
    const tags = [
      tag({ id: 'scene-normal', scope: 'scene', category: 'subject' }),
      tag({ id: 'style-low', priority: 'low' }),
      tag({ id: 'locked-scene', scope: 'scene', locked: true }),
      tag({ id: 'style-high', priority: 'high' }),
      tag({ id: 'style-normal' }),
    ]
    expect(orderTags(tags).map(item => item.id)).toEqual([
      'locked-scene', 'style-high', 'style-normal', 'style-low', 'scene-normal',
    ])
  })

  it('is stable for equal ranks', () => {
    const tags = [tag({ id: 'b' }), tag({ id: 'a' })]
    expect(orderTags(tags).map(item => item.id)).toEqual(['a', 'b'])
  })
})

describe('prompt compilation', () => {
  it('emits locked, style, scene, then the user request', () => {
    const compiled = compilePrompt({
      tags: [
        tag({ id: 'lock', label: '锁定水彩', phrase: 'watercolor', locked: true }),
        tag({ id: 'style', label: '莫兰迪', phrase: 'muted palette', category: 'color' }),
        tag({ id: 'scene', label: '狐狸', phrase: 'a fox', category: 'subject', scope: 'scene' }),
      ],
      request: '在森林里',
      tagVersion: 4,
      revision: 7,
    })
    expect(compiled.prompt).toContain('[Mandatory constraints')
    expect(compiled.prompt).toContain('- watercolor')
    expect(compiled.prompt).toContain('[Consistent visual identity]')
    expect(compiled.prompt).toContain('- muted palette')
    expect(compiled.prompt).toContain('[This image]')
    expect(compiled.prompt).toContain('- a fox')
    expect(compiled.prompt).toContain('[User request]\n在森林里')
    // Every active tag contributes text and is recorded.
    expect(compiled.tagIds).toEqual(['lock', 'style', 'scene'])
    expect(compiled.lockedTagIds).toEqual(['lock'])
    expect(compiled.tagVersion).toBe(4)
    expect(compiled.revision).toBe(7)
  })

  it('omits empty blocks', () => {
    const compiled = compilePrompt({ tags: [], request: 'a cat', tagVersion: 0, revision: 1 })
    expect(compiled.prompt).toBe('[User request]\na cat')
    expect(compiled.warnings).toEqual([])
  })

  it('warns when nothing can be drawn', () => {
    const compiled = compilePrompt({ tags: [], request: '   ', tagVersion: 0, revision: 1 })
    expect(compiled.warnings).toHaveLength(1)
  })

  it('keeps a locked tag in the prompt even when the request repeats it', () => {
    const compiled = compilePrompt({
      tags: [tag({ id: 'lock', label: '水彩', phrase: 'watercolor', locked: true })],
      request: 'watercolor fox',
      tagVersion: 1,
      revision: 2,
    })
    expect(compiled.prompt.match(/watercolor/g)?.length).toBe(2)
    expect(compiled.lockedTagIds).toEqual(['lock'])
  })

  it('is deterministic for the same input', () => {
    const input = {
      tags: [tag({ id: 'a', label: 'A', phrase: 'alpha' }), tag({ id: 'b', label: 'B', phrase: 'beta' })],
      request: 'same',
      tagVersion: 2,
      revision: 3,
    }
    expect(compilePrompt(input).prompt).toBe(compilePrompt(input).prompt)
  })
})

describe('conflict detection', () => {
  it('blocks when the request negates a locked tag', () => {
    const conflicts = detectConflicts({
      tags: [tag({ id: 'a', label: '水彩', phrase: 'watercolor', locked: true })],
      request: '不要水彩',
    })
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ tagId: 'a', kind: 'locked-edit', severity: 'block' })
  })

  it('blocks English negation too', () => {
    const conflicts = detectConflicts({
      tags: [tag({ id: 'a', label: 'Watercolor', phrase: 'watercolor', locked: true })],
      request: 'no watercolor this time',
    })
    expect(conflicts[0]?.severity).toBe('block')
  })

  it('does not raise a conflict for a new subject', () => {
    const conflicts = detectConflicts({
      tags: [tag({ id: 'a', label: '水彩', phrase: 'watercolor', locked: true })],
      request: '画一只狐狸',
    })
    expect(conflicts).toEqual([])
  })

  it('does not block a non-locked tag', () => {
    const conflicts = detectConflicts({
      tags: [tag({ id: 'a', label: '水彩', phrase: 'watercolor', locked: false })],
      request: '不要水彩',
    })
    expect(conflicts).toEqual([])
  })

  it('warns about a tag with no phrase', () => {
    const conflicts = detectConflicts({
      tags: [tag({ id: 'a', label: '空', phrase: '' })],
      request: 'anything',
    })
    expect(conflicts[0]).toMatchObject({ kind: 'empty-phrase', severity: 'warn' })
  })
})

describe('grouping and digest', () => {
  it('groups by category in panel order and drops empty groups', () => {
    const groups = groupTags([
      tag({ id: 'a', category: 'color', label: '配色' }),
      tag({ id: 'b', category: 'style', label: '风格' }),
    ])
    expect(groups.map(group => group.category)).toEqual(['style', 'color'])
  })

  it('describes an empty document', () => {
    expect(describeTags([])).toBe('No intent tags yet.')
  })

  it('marks locked, scope, and non-normal priority in the digest', () => {
    const digest = describeTags([tag({ id: 'a', label: '水彩', phrase: 'watercolor', locked: true, priority: 'high' })])
    expect(digest).toContain('水彩')
    expect(digest).toContain('locked')
    expect(digest).toContain('high')
  })
})

describe('empty document', () => {
  it('starts at version zero with one prompt revision available', () => {
    const document = emptyDocument()
    expect(document.version).toBe(0)
    expect(document.nextRevision).toBe(1)
    expect(document.tags).toEqual([])
  })
})
