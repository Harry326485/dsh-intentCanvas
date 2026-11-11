import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyDocument, type IntentDocument } from '../../src/intent/model'
import { applyMutation, extractTags, mergeSuggestions, type MutationResult } from '../../src/intent/operations'
import { IntentStore, documentFileName, validateDocument } from '../../src/intent/store'

/** Deterministic id factory so assertions can name tags. */
function ids(prefix = 't'): () => string {
  let index = 0
  return () => `${prefix}${String(++index)}`
}

/** Apply one mutation and assert it changed the document. */
function applied(document: IntentDocument, result: MutationResult): IntentDocument {
  expect(result.changed).toBe(true)
  return result.document
}

describe('add', () => {
  it('appends a tag and bumps the version', () => {
    const document = emptyDocument()
    const result = applyMutation(document, {
      kind: 'add',
      draft: { label: '水彩', phrase: 'watercolor', category: 'style' },
    }, { id: ids(), now: 100 })
    expect(result.changed).toBe(true)
    expect(result.document.version).toBe(1)
    expect(result.document.tags[0]).toMatchObject({ label: '水彩', phrase: 'watercolor', category: 'style' })
    expect(result.document.changes.at(-1)).toMatchObject({ action: 'add', label: '水彩' })
  })

  it('refuses a duplicate and reports the existing tag', () => {
    const first = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩' } }, { id: ids(), now: 1 })
    const second = applyMutation(first.document, { kind: 'add', draft: { label: '水彩' } }, { id: ids(), now: 2 })
    expect(second.changed).toBe(false)
    expect(second.reason).toContain('already covers this')
    expect(second.tagId).toBe('t1')
    expect(second.document.version).toBe(1)
  })

  it('enforces the tag cap', () => {
    let document = emptyDocument()
    for (let index = 0; index < 60; index += 1) {
      document = applied(document, applyMutation(document, { kind: 'add', draft: { label: `tag-${String(index)}` } }, { id: ids(`x${String(index)}-`) }))
    }
    const overflow = applyMutation(document, { kind: 'add', draft: { label: 'one too many' } }, { id: ids('y') })
    expect(overflow.changed).toBe(false)
    expect(overflow.reason).toContain('at most 60')
  })
})

describe('update and remove', () => {
  function seeded(): { document: IntentDocument; id: string } {
    const result = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } }, { id: ids(), now: 1 })
    return { document: result.document, id: result.tagId ?? '' }
  }

  it('updates a phrase', () => {
    const { document, id } = seeded()
    const result = applyMutation(document, { kind: 'update', tagId: id, patch: { phrase: 'loose watercolor wash' } }, { now: 2 })
    expect(result.changed).toBe(true)
    expect(result.document.tags[0]?.phrase).toBe('loose watercolor wash')
  })

  it('refuses to update a locked tag without force', () => {
    const { document, id } = seeded()
    const locked = applied(document, applyMutation(document, { kind: 'setLocked', tagId: id, locked: true }, { now: 2 }))
    const refused = applyMutation(locked, { kind: 'update', tagId: id, patch: { phrase: 'nope' } }, { now: 3 })
    expect(refused.changed).toBe(false)
    expect(refused.reason).toContain('locked')
    const forced = applyMutation(locked, { kind: 'update', tagId: id, patch: { phrase: 'yes' } }, { now: 4, force: true })
    expect(forced.changed).toBe(true)
    expect(forced.document.tags[0]?.phrase).toBe('yes')
  })

  it('refuses to remove a locked tag without force', () => {
    const { document, id } = seeded()
    const locked = applied(document, applyMutation(document, { kind: 'setLocked', tagId: id, locked: true }, { now: 2 }))
    expect(applyMutation(locked, { kind: 'remove', tagId: id }, { now: 3 }).changed).toBe(false)
    expect(applyMutation(locked, { kind: 'remove', tagId: id }, { now: 3, force: true }).changed).toBe(true)
  })

  it('refuses an update that would duplicate another tag', () => {
    let document = emptyDocument()
    document = applied(document, applyMutation(document, { kind: 'add', draft: { label: '水彩' } }, { id: ids('a') }))
    const second = applyMutation(document, { kind: 'add', draft: { label: '油画' } }, { id: ids('b') })
    document = second.document
    const clash = applyMutation(document, { kind: 'update', tagId: second.tagId ?? '', patch: { label: '水彩' } }, { now: 5 })
    expect(clash.changed).toBe(false)
    expect(clash.reason).toContain('already covers this')
  })

  it('reports a missing tag', () => {
    const { document } = seeded()
    expect(applyMutation(document, { kind: 'remove', tagId: 'nope' }).changed).toBe(false)
  })
})

describe('lock state', () => {
  it('refuses unlocking or bulk replacement of locked decisions without user authority', () => {
    const added = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩', locked: true } }, { id: ids() })
    const tagId = added.tagId!
    for (const result of [
      applyMutation(added.document, { kind: 'setLocked', tagId, locked: false }),
      applyMutation(added.document, { kind: 'replaceAll', tags: [] }),
      applyMutation(added.document, { kind: 'replaceAll', tags: [{ ...added.document.tags[0]!, phrase: 'oil' }] }),
    ]) {
      expect(result.changed).toBe(false)
      expect(result.document).toEqual(added.document)
    }
    const unlocked = applyMutation(added.document, { kind: 'setLocked', tagId, locked: false }, { force: true })
    expect(unlocked.document.tags[0]?.locked).toBe(false)
    expect(unlocked.document.changes.at(-1)?.action).toBe('unlock')
  })
  it('is a no-op when the state already matches', () => {
    const added = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩' } }, { id: ids() })
    const result = applyMutation(added.document, { kind: 'setLocked', tagId: added.tagId ?? '', locked: false })
    expect(result.changed).toBe(false)
    expect(result.reason).toContain('already matches')
  })

  it('records lock and unlock in the change log', () => {
    const added = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩' } }, { id: ids() })
    const locked = applyMutation(added.document, { kind: 'setLocked', tagId: added.tagId ?? '', locked: true })
    expect(locked.document.changes.map(change => change.action)).toEqual(['add', 'lock'])
  })
})

describe('agent suggestions', () => {
  it('adds only the tags the user does not already have', () => {
    const document = applied(
      emptyDocument(),
      applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } }, { id: ids() }),
    )
    const merged = mergeSuggestions(document, [
      { label: '水彩', phrase: 'watercolor' },
      { label: '莫兰迪配色', phrase: 'muted Morandi color palette', category: 'color' },
    ], { id: ids('m'), now: 5 })
    expect(merged.added.map(tag => tag.label)).toEqual(['莫兰迪配色'])
    expect(merged.skipped).toEqual(['水彩'])
    expect(merged.added[0]?.origin).toBe('agent')
  })

  it('never unlocks or overwrites a locked tag', () => {
    const added = applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩' } }, { id: ids() })
    const locked = applyMutation(added.document, { kind: 'setLocked', tagId: added.tagId ?? '', locked: true })
    const merged = mergeSuggestions(locked.document, [{ label: '水彩', phrase: 'different phrase' }], { id: ids('m') })
    expect(merged.added).toEqual([])
    expect(merged.document.tags[0]?.phrase).toBe('水彩')
    expect(merged.document.tags[0]?.locked).toBe(true)
  })
})

describe('extraction', () => {
  it('finds bilingual style vocabulary', () => {
    const drafts = extractTags('想要水彩风格的狐狸，暖色调')
    expect(drafts.map(draft => draft.label)).toEqual(expect.arrayContaining(['水彩', '暖色调']))
  })

  it('finds English vocabulary', () => {
    const drafts = extractTags('a cyberpunk city at night with neon lighting')
    expect(drafts.map(draft => draft.label)).toEqual(expect.arrayContaining(['赛博朋克', '霓虹光']))
  })

  it('returns nothing for an empty request', () => {
    expect(extractTags('   ')).toEqual([])
  })

  it('assigns the right categories', () => {
    const drafts = extractTags('水彩')
    expect(drafts[0]).toMatchObject({ category: 'style', scope: 'style' })
  })
})

describe('persistence', () => {
  it('round-trips a document through disk', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    const document = applied(emptyDocument(), applyMutation(emptyDocument(), { kind: 'add', draft: { label: '水彩', phrase: 'watercolor' } }, { id: ids() }))
    await store.save('session-a', document)
    const loaded = await store.load('session-a')
    expect(loaded.tags).toEqual(document.tags)
    expect(loaded.version).toBe(document.version)
  })

  it('isolates two sessions', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    await store.save('session-a', applied(emptyDocument(), applyMutation(emptyDocument(), { kind: 'add', draft: { label: 'A' } }, { id: ids() })))
    await store.save('session-b', applied(emptyDocument(), applyMutation(emptyDocument(), { kind: 'add', draft: { label: 'B' } }, { id: ids() })))
    expect((await store.load('session-a')).tags.map(tag => tag.label)).toEqual(['A'])
    expect((await store.load('session-b')).tags.map(tag => tag.label)).toEqual(['B'])
  })

  it('gives each session its own file name', () => {
    expect(documentFileName('session-a')).not.toBe(documentFileName('session-b'))
    expect(documentFileName('session-a')).toMatch(/^[a-f0-9]{32}\.json$/)
  })

  it('starts empty when the file is missing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    expect(await store.load('never-written')).toEqual(emptyDocument())
  })

  it('degrades to an empty document on corrupt JSON', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    await store.save('broken', emptyDocument())
    await writeFile(store.pathFor('broken'), '{not json', 'utf8')
    expect(await store.load('broken')).toEqual(emptyDocument())
  })

  it('serializes concurrent updates without losing one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    let counter = 0
    await Promise.all(Array.from({ length: 8 }, () => store.update('session-q', current => ({
      ...current,
      version: current.version + 1,
    }))))
    const loaded = await store.load('session-q')
    expect(loaded.version).toBe(8)
    void counter
  })

  it('writes a readable JSON file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'intent-store-'))
    const store = new IntentStore(home)
    await store.save('session-r', emptyDocument())
    const text = await readFile(store.pathFor('session-r'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ schemaVersion: 1, version: 0 })
  })
})

describe('document validation', () => {
  it('drops malformed tags and repairs the revision counter', () => {
    const document = validateDocument({
      version: 3,
      tags: [
        { id: 'ok', label: '水彩', phrase: 'watercolor', category: 'style', scope: 'style', priority: 'normal', locked: false, origin: 'user', updatedAt: 1 },
        { id: '', label: 'bad' },
        { id: 'bad-category', label: 'x', phrase: 'x', category: 'nope', scope: 'style', priority: 'normal' },
      ],
      prompts: [{ revision: 9, prompt: 'p', tagVersion: 1, tagIds: [], lockedTagIds: [], tags: [], request: '', createdAt: 1 }],
      nextRevision: 2,
    })
    expect(document.tags).toHaveLength(1)
    expect(document.nextRevision).toBe(10)
  })

  it('returns an empty document for junk', () => {
    expect(validateDocument('nope')).toEqual(emptyDocument())
    expect(validateDocument(null)).toEqual(emptyDocument())
  })

  it('deduplicates tag ids', () => {
    const base = { label: 'x', phrase: 'x', category: 'style', scope: 'style', priority: 'normal', locked: false, origin: 'user', updatedAt: 1 }
    const document = validateDocument({ tags: [{ id: 'dup', ...base }, { id: 'dup', ...base }] })
    expect(document.tags).toHaveLength(1)
  })
})
