/**
 * IntentCanvas document operations shared by the agent tools and the panel.
 *
 * Every mutation goes through `applyMutation` so the two entry points produce
 * identical documents: same validation, same duplicate handling, same locked
 * tag protection, same provenance log. The Host owns the authoritative copy;
 * the browser sends the same mutation shape over HTTP.
 */
import { randomUUID } from 'node:crypto'
import {
  STYLE_ANCHOR_DIMENSIONS,
  TAG_LIMITS,
  findDuplicate,
  isStyleAnchorDimension,
  normalizeDraft,
  normalizeText,
  type IntentDocument,
  type IntentTag,
  type StyleAnchor,
  type StyleAnchorDimension,
  type TagCategory,
  type TagDraft,
  type TagScope,
} from './model.js'
import { appendChange } from './store.js'

/** The mutation vocabulary the panel and the tools share. */
export type IntentMutation =
  | { kind: 'add'; draft: TagDraft; origin?: IntentTag['origin'] }
  | { kind: 'addMany'; drafts: readonly TagDraft[]; origin?: IntentTag['origin'] }
  | { kind: 'update'; tagId: string; patch: Partial<TagDraft> }
  | { kind: 'remove'; tagId: string }
  | { kind: 'setLocked'; tagId: string; locked: boolean }
  | { kind: 'replaceAll'; tags: IntentTag[] }
  | {
    kind: 'setStyleAnchor'
    attachmentId: string
    label?: string
    dimensions?: readonly StyleAnchorDimension[]
    locked?: boolean
    revision?: number
  }
  | { kind: 'clearStyleAnchor' }

/** Result of one mutation, including a reason when it was refused. */
export interface MutationResult {
  document: IntentDocument
  changed: boolean
  /** Human-facing refusal reason; present only when `changed` is false. */
  reason?: string
  /** Id of the tag that was created or updated. */
  tagId?: string
}

/** Id generator kept injectable so tests are deterministic. */
export type IdFactory = () => string

const defaultId: IdFactory = () => randomUUID()

/**
 * Apply one mutation to a document, returning a new document.
 *
 * Locked tags are hard constraints: `update`, `remove` and `setLocked:false`
 * on a locked tag are refused unless the mutation explicitly carries
 * `force`, which only a user-authorized path (the panel) sets. The agent never
 * gets to set `force` because its tool schema does not expose it.
 */
export function applyMutation(
  document: IntentDocument,
  mutation: IntentMutation,
  options: { now?: number; id?: IdFactory; force?: boolean } = {},
): MutationResult {
  const now = options.now ?? Date.now()
  const newId = options.id ?? defaultId
  switch (mutation.kind) {
    case 'add': return addTag(document, mutation.draft, mutation.origin ?? 'user', { now, id: newId })
    case 'addMany': return addManyTags(document, mutation.drafts, mutation.origin ?? 'user', { now, id: newId })
    case 'update': return updateTag(document, mutation.tagId, mutation.patch, { now, force: options.force === true })
    case 'remove': return removeTag(document, mutation.tagId, { now, force: options.force === true })
    case 'setLocked': return setLocked(document, mutation.tagId, mutation.locked, { now, force: options.force === true })
    case 'replaceAll': return replaceAll(document, mutation.tags, { now, force: options.force === true })
    case 'setStyleAnchor': return setStyleAnchor(document, mutation, { now, force: options.force === true })
    case 'clearStyleAnchor': return clearStyleAnchor(document, { now, force: options.force === true })
  }
}

function addManyTags(
  document: IntentDocument,
  drafts: readonly TagDraft[],
  origin: IntentTag['origin'],
  options: { now: number; id: IdFactory },
): MutationResult {
  if (drafts.length === 0) return { document, changed: false, reason: 'No tags provided.' }
  let tags = [...document.tags]
  let changes = document.changes
  let addedCount = 0
  const skipped: string[] = []
  for (const draft of drafts) {
    if (tags.length >= TAG_LIMITS.maxTags) {
      skipped.push(draft.label || '(limit)')
      continue
    }
    const normalized = normalizeDraft(draft, { id: options.id(), now: options.now, origin })
    if ('error' in normalized) {
      skipped.push(`${draft.label || '(invalid)'} (${normalized.error})`)
      continue
    }
    if (findDuplicate(tags, { label: normalized.tag.label, phrase: normalized.tag.phrase }) !== undefined) {
      skipped.push(normalized.tag.label)
      continue
    }
    tags = [...tags, normalized.tag]
    changes = appendChange({ ...document, changes }, { action: 'add', tagId: normalized.tag.id, label: normalized.tag.label, at: options.now })
    addedCount++
  }
  if (addedCount === 0) {
    return { document, changed: false, reason: skipped.length > 0 ? `All tags skipped or already present: ${skipped.join(', ')}.` : 'No tags added.' }
  }
  return {
    document: bump(document, { tags, changes }),
    changed: true,
    ...(skipped.length > 0 ? { reason: `Added ${addedCount} tag(s); skipped ${skipped.join(', ')}.` } : {}),
  }
}

function setStyleAnchor(
  document: IntentDocument,
  mutation: Extract<IntentMutation, { kind: 'setStyleAnchor' }>,
  options: { now: number; force: boolean },
): MutationResult {
  const existing = document.styleAnchor
  if (existing !== undefined && existing.locked && !options.force) {
    return { document, changed: false, reason: 'Visual style anchor is locked. The user must unlock or clear it in the panel first.' }
  }
  const attachmentId = normalizeText(mutation.attachmentId)
  if (attachmentId.length === 0 || attachmentId.length > 200) {
    return { document, changed: false, reason: 'Style anchor attachmentId must be a non-empty attachment id.' }
  }
  const dims = mutation.dimensions !== undefined && mutation.dimensions.length > 0
    ? [...new Set(mutation.dimensions.filter(isStyleAnchorDimension))]
    : [...STYLE_ANCHOR_DIMENSIONS]
  const label = mutation.label === undefined ? undefined : normalizeText(mutation.label).slice(0, TAG_LIMITS.maxLabelChars)
  const styleAnchor: StyleAnchor = {
    attachmentId,
    ...(label !== undefined && label.length > 0 ? { label } : {}),
    dimensions: dims.length > 0 ? dims : [...STYLE_ANCHOR_DIMENSIONS],
    locked: mutation.locked === true,
    ...(typeof mutation.revision === 'number' && Number.isInteger(mutation.revision) && mutation.revision >= 0 ? { revision: mutation.revision } : {}),
    updatedAt: options.now,
  }
  return {
    document: bump(document, { styleAnchor }),
    changed: true,
  }
}

function clearStyleAnchor(
  document: IntentDocument,
  options: { now: number; force: boolean },
): MutationResult {
  if (document.styleAnchor === undefined) return { document, changed: false, reason: 'No visual style anchor is set.' }
  if (document.styleAnchor.locked && !options.force) {
    return { document, changed: false, reason: 'Visual style anchor is locked. The user must unlock or clear it in the panel first.' }
  }
  const next: IntentDocument = { ...document, version: document.version + 1 }
  delete next.styleAnchor
  return { document: next, changed: true }
}

function bump(document: IntentDocument, patch: Partial<IntentDocument>): IntentDocument {
  return { ...document, ...patch, version: document.version + 1 }
}

function addTag(
  document: IntentDocument,
  draft: TagDraft,
  origin: IntentTag['origin'],
  options: { now: number; id: IdFactory },
): MutationResult {
  if (document.tags.length >= TAG_LIMITS.maxTags) {
    return { document, changed: false, reason: `A session holds at most ${TAG_LIMITS.maxTags} intent tags.` }
  }
  const normalized = normalizeDraft(draft, { id: options.id(), now: options.now, origin })
  if ('error' in normalized) return { document, changed: false, reason: normalized.error }
  const duplicate = findDuplicate(document.tags, { label: normalized.tag.label, phrase: normalized.tag.phrase })
  if (duplicate !== undefined) {
    return { document, changed: false, reason: `Tag "${duplicate.label}" already covers this.`, tagId: duplicate.id }
  }
  return {
    document: bump(document, {
      tags: [...document.tags, normalized.tag],
      changes: appendChange(document, { action: 'add', tagId: normalized.tag.id, label: normalized.tag.label, at: options.now }),
    }),
    changed: true,
    tagId: normalized.tag.id,
  }
}

function updateTag(
  document: IntentDocument,
  tagId: string,
  patch: Partial<TagDraft>,
  options: { now: number; force: boolean },
): MutationResult {
  const existing = document.tags.find(tag => tag.id === tagId)
  if (existing === undefined) return { document, changed: false, reason: 'No such tag.' }
  if (existing.locked && !options.force) {
    return { document, changed: false, reason: `Tag "${existing.label}" is locked. The user must unlock it first.` }
  }
  const merged = normalizeDraft({
    label: patch.label ?? existing.label,
    phrase: patch.phrase ?? existing.phrase,
    category: patch.category ?? existing.category,
    scope: patch.scope ?? existing.scope,
    priority: patch.priority ?? existing.priority,
    locked: patch.locked ?? existing.locked,
  }, { id: existing.id, now: options.now, origin: existing.origin })
  if ('error' in merged) return { document, changed: false, reason: merged.error }
  const duplicate = findDuplicate(document.tags.filter(tag => tag.id !== tagId), { label: merged.tag.label, phrase: merged.tag.phrase })
  if (duplicate !== undefined) {
    return { document, changed: false, reason: `Tag "${duplicate.label}" already covers this.`, tagId: duplicate.id }
  }
  return {
    document: bump(document, {
      tags: document.tags.map(tag => tag.id === tagId ? merged.tag : tag),
      changes: appendChange(document, { action: 'update', tagId, label: merged.tag.label, at: options.now }),
    }),
    changed: true,
    tagId,
  }
}

function removeTag(document: IntentDocument, tagId: string, options: { now: number; force: boolean }): MutationResult {
  const existing = document.tags.find(tag => tag.id === tagId)
  if (existing === undefined) return { document, changed: false, reason: 'No such tag.' }
  if (existing.locked && !options.force) {
    return { document, changed: false, reason: `Tag "${existing.label}" is locked. The user must unlock it first.` }
  }
  return {
    document: bump(document, {
      tags: document.tags.filter(tag => tag.id !== tagId),
      changes: appendChange(document, { action: 'remove', tagId, label: existing.label, at: options.now }),
    }),
    changed: true,
    tagId,
  }
}

function setLocked(document: IntentDocument, tagId: string, locked: boolean, options: { now: number; force: boolean }): MutationResult {
  const existing = document.tags.find(tag => tag.id === tagId)
  if (existing === undefined) return { document, changed: false, reason: 'No such tag.' }
  if (existing.locked === locked) return { document, changed: false, reason: 'Lock state already matches.', tagId }
  if (existing.locked && !locked && !options.force) {
    return { document, changed: false, reason: `Tag "${existing.label}" is locked. The user must unlock it in the tag panel.` }
  }
  return {
    document: bump(document, {
      tags: document.tags.map(tag => tag.id === tagId ? { ...tag, locked, updatedAt: options.now } : tag),
      changes: appendChange(document, {
        action: locked ? 'lock' : 'unlock',
        tagId,
        label: existing.label,
        at: options.now,
      }),
    }),
    changed: true,
    tagId,
  }
}

/** Replace the whole tag list (used by the panel's bulk edit and by imports). */
function replaceAll(document: IntentDocument, tags: IntentTag[], options: { now: number; force: boolean }): MutationResult {
  if (!options.force) {
    for (const locked of document.tags.filter(tag => tag.locked)) {
      const replacement = tags.find(tag => tag.id === locked.id)
      if (replacement === undefined || !replacement.locked || replacement.label !== locked.label
        || replacement.phrase !== locked.phrase || replacement.category !== locked.category
        || replacement.scope !== locked.scope || replacement.priority !== locked.priority) {
        return { document, changed: false, reason: `Tag "${locked.label}" is locked. The user must unlock it first.` }
      }
    }
  }
  if (tags.length > TAG_LIMITS.maxTags) {
    return { document, changed: false, reason: `A session holds at most ${TAG_LIMITS.maxTags} intent tags.` }
  }
  const seen = new Set<string>()
  const next: IntentTag[] = []
  for (const tag of tags) {
    if (seen.has(tag.id)) continue
    seen.add(tag.id)
    next.push({ ...tag, updatedAt: tag.updatedAt || options.now })
  }
  return { document: bump(document, { tags: next }), changed: true }
}

/**
 * Merge an agent's suggested tags into the document without touching locked
 * tags and without duplicating what the user already has. Suggestions arrive
 * as plain drafts; accepted ones are recorded with `origin: 'agent'`.
 */
export function mergeSuggestions(
  document: IntentDocument,
  suggestions: readonly TagDraft[],
  options: { now?: number; id?: IdFactory } = {},
): { document: IntentDocument; added: IntentTag[]; skipped: string[] } {
  let current = document
  const added: IntentTag[] = []
  const skipped: string[] = []
  for (const suggestion of suggestions) {
    const result = applyMutation(current, { kind: 'add', draft: suggestion, origin: 'agent' }, options)
    if (result.changed) {
      current = result.document
      const tag = current.tags[current.tags.length - 1]
      if (tag !== undefined) added.push(tag)
    } else {
      skipped.push(suggestion.label)
    }
  }
  return { document: current, added, skipped }
}

/**
 * Deterministic tag extraction from free-form natural language.
 *
 * This is the fallback path when the model does not call the tag tool: it
 * recognizes well-known visual vocabulary in both Chinese and English so a
 * first draft of tags always exists. The model may always refine the result.
 */
const LEXICON: { category: TagCategory; scope: TagScope; label: string; phrase: string; keys: string[] }[] = [
  { category: 'style', scope: 'style', label: '水彩', phrase: 'watercolor painting', keys: ['水彩', 'watercolor', 'water colour'] },
  { category: 'style', scope: 'style', label: '油画', phrase: 'oil painting', keys: ['油画', 'oil painting'] },
  { category: 'style', scope: 'style', label: '扁平插画', phrase: 'flat vector illustration', keys: ['扁平', 'flat design', 'flat illustration', 'vector'] },
  { category: 'style', scope: 'style', label: '写实摄影', phrase: 'photorealistic photograph', keys: ['写实', 'photo-real', 'photorealistic', '摄影', 'photograph'] },
  { category: 'style', scope: 'style', label: '动漫', phrase: 'anime illustration', keys: ['动漫', '二次元', 'anime', 'manga'] },
  { category: 'style', scope: 'style', label: '极简', phrase: 'minimalist', keys: ['极简', 'minimal'] },
  { category: 'style', scope: 'style', label: '赛博朋克', phrase: 'cyberpunk', keys: ['赛博朋克', 'cyberpunk'] },
  { category: 'color', scope: 'style', label: '莫兰迪配色', phrase: 'muted Morandi color palette', keys: ['莫兰迪', 'morandi'] },
  { category: 'color', scope: 'style', label: '高饱和', phrase: 'vivid saturated colors', keys: ['高饱和', 'saturated', 'vivid'] },
  { category: 'color', scope: 'style', label: '黑白', phrase: 'monochrome black and white', keys: ['黑白', 'monochrome', 'black and white'] },
  { category: 'color', scope: 'style', label: '暖色调', phrase: 'warm color palette', keys: ['暖色', 'warm tone', 'warm color'] },
  { category: 'color', scope: 'style', label: '冷色调', phrase: 'cool color palette', keys: ['冷色', 'cool tone', 'cool color'] },
  { category: 'lighting', scope: 'style', label: '黄金时刻', phrase: 'golden hour lighting', keys: ['黄金时刻', 'golden hour'] },
  { category: 'lighting', scope: 'style', label: '柔和光', phrase: 'soft diffused lighting', keys: ['柔和光', 'soft light', 'soft lighting'] },
  { category: 'lighting', scope: 'style', label: '逆光', phrase: 'backlit silhouette', keys: ['逆光', 'backlight', 'backlit'] },
  { category: 'lighting', scope: 'style', label: '霓虹光', phrase: 'neon lighting', keys: ['霓虹', 'neon'] },
  { category: 'composition', scope: 'style', label: '中心构图', phrase: 'centered composition', keys: ['中心构图', 'centered composition', 'center composition'] },
  { category: 'composition', scope: 'scene', label: '特写', phrase: 'close-up shot', keys: ['特写', 'close-up', 'closeup'] },
  { category: 'composition', scope: 'scene', label: '全景', phrase: 'wide establishing shot', keys: ['全景', 'wide shot', 'panorama'] },
  { category: 'mood', scope: 'style', label: '治愈', phrase: 'warm healing atmosphere', keys: ['治愈', 'healing', 'cozy'] },
  { category: 'mood', scope: 'style', label: '孤独', phrase: 'lonely quiet mood', keys: ['孤独', 'lonely', 'melancholy'] },
  { category: 'medium', scope: 'style', label: '胶片质感', phrase: '35mm film grain', keys: ['胶片', 'film grain', 'analog'] },
  { category: 'medium', scope: 'style', label: '3D 渲染', phrase: '3D rendered', keys: ['3d', '3d渲染', 'cgi', 'blender'] },
]

/**
 * Extract tag drafts from a natural-language request.
 * Matching is substring-based and case-insensitive; each lexicon entry yields
 * at most one draft, and the caller decides whether to apply them.
 */
export function extractTags(request: string): TagDraft[] {
  const text = normalizeText(request).toLocaleLowerCase()
  if (text.length === 0) return []
  const drafts: TagDraft[] = []
  const seen = new Set<string>()
  for (const entry of LEXICON) {
    if (seen.has(entry.label)) continue
    if (!entry.keys.some(key => text.includes(key))) continue
    seen.add(entry.label)
    drafts.push({ label: entry.label, phrase: entry.phrase, category: entry.category, scope: entry.scope })
  }
  return drafts
}

/** The lexicon, exposed for tests and for the panel's suggestion chips. */
export function suggestionVocabulary(): readonly { category: TagCategory; label: string; phrase: string }[] {
  return LEXICON.map(entry => ({ category: entry.category, label: entry.label, phrase: entry.phrase }))
}

export { appendChange }
