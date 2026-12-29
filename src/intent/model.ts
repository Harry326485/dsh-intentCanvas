/**
 * IntentCanvas core model: visual, editable, persistent semantic tags.
 *
 * This module is deliberately pure and dependency-free so the same rules run in
 * the Host (tool handlers, prompt compiler) and in the browser (panel editing)
 * and so HCI experiments can replay a tag document deterministically.
 */

/** The semantic categories a tag can belong to, in panel display order. */
export const TAG_CATEGORIES = [
  'style',
  'color',
  'lighting',
  'composition',
  'subject',
  'scene',
  'mood',
  'medium',
  'detail',
] as const

export type TagCategory = typeof TAG_CATEGORIES[number]

/**
 * Scope separates durable style constraints from this-round scene needs:
 * - `style`  survives across generations and defines the series identity.
 * - `scene` is consumed after successful generation unless locked.
 */
export const TAG_SCOPES = ['style', 'scene'] as const
export type TagScope = typeof TAG_SCOPES[number]

/** Priority decides ordering inside the compiled prompt and conflict weight. */
export const TAG_PRIORITIES = ['high', 'normal', 'low'] as const
export type TagPriority = typeof TAG_PRIORITIES[number]

/**
 * Visual dimensions a pinned reference image (Visual Style Anchor) can lock
 * across a series. Subject/character is deliberately excluded so every new
 * generation replaces the subject while preserving the series look.
 */
export const STYLE_ANCHOR_DIMENSIONS = ['style', 'palette', 'lighting', 'layout', 'typography'] as const
export type StyleAnchorDimension = typeof STYLE_ANCHOR_DIMENSIONS[number]

/** A pinned reference image anchoring the visual style/layout of a series. */
export interface StyleAnchor {
  /** Attachment ID (e.g. "sha256:...") of the reference image. */
  attachmentId: string
  /** Optional human-facing label (e.g. "Series anchor — Yasuo"). */
  label?: string
  /** Visual dimensions to inherit from the anchor (never includes subject). */
  dimensions: StyleAnchorDimension[]
  /** When locked, the agent may not replace or clear it without user unlock. */
  locked: boolean
  /** Optional prompt revision that produced this anchor image. */
  revision?: number
  updatedAt: number
}

/** One user-visible intent tag. */
export interface IntentTag {
  /** Stable id, unique inside one session document. */
  id: string
  /** Short human-facing label, e.g. "水彩" or "黄昏光线". */
  label: string
  /** The phrase handed to the image model inside the compiled prompt. */
  phrase: string
  category: TagCategory
  scope: TagScope
  priority: TagPriority
  /** A locked tag is a hard constraint the agent may never change silently. */
  locked: boolean
  /** Who introduced the tag: the user, or an agent proposal the user accepted. */
  origin: 'user' | 'agent' | 'preset'
  /** Epoch milliseconds of the last edit, for ordering and audit. */
  updatedAt: number
}

/** Conflict severities: `block` stops a silent overwrite, `warn` only informs. */
export type ConflictSeverity = 'block' | 'warn'

/** A detected clash between an incoming request and the stored tags. */
export interface TagConflict {
  /** Tag the request appears to contradict. */
  tagId: string
  tagLabel: string
  kind: 'locked-edit' | 'style-drift' | 'duplicate' | 'empty-phrase'
  severity: ConflictSeverity
  /** Human-facing explanation, already localized by the caller. */
  message: string
}

/** A proposed tag mutation, used by both agent tools and the panel. */
export interface TagDraft {
  label: string
  phrase?: string
  category?: TagCategory
  scope?: TagScope
  priority?: TagPriority
  locked?: boolean
}

/** A single applied mutation, kept for provenance and HCI replay. */
export interface TagChange {
  action: 'add' | 'update' | 'remove' | 'lock' | 'unlock'
  tagId: string
  label: string
  at: number
}

/** One compiled prompt plus the tag snapshot it was built from. */
export interface CompiledPrompt {
  prompt: string
  /** Ordered tag ids that contributed text, strongest constraint first. */
  tagIds: string[]
  /** Locked tags present in the snapshot, whether or not they emitted text. */
  lockedTagIds: string[]
  /** Version of the tag document the prompt was compiled from. */
  tagVersion: number
  /** Monotonic prompt revision inside one session. */
  revision: number
  /** Warnings that must reach the user before generation. */
  warnings: string[]
}

/** A prompt version stored beside the generated image for traceability. */
export interface PromptRecord {
  revision: number
  prompt: string
  tagVersion: number
  tagIds: string[]
  lockedTagIds: string[]
  /** Snapshot of the tags at compile time; the full state is reconstructable. */
  tags: IntentTag[]
  /** The user's natural-language request that triggered this compilation. */
  request: string
  createdAt: number
  /** Attachment ids produced from this prompt, filled after generation. */
  attachmentIds?: string[]
  /** Active visual style anchor attachment id at compile time, if any. */
  styleAnchorAttachmentId?: string
  /** E1 user review of the generated image, filled when the user marks its checklist. */
  review?: import('./verify.js').UserReview
}

/** The whole per-session document persisted by the Host. */
export interface IntentDocument {
  schemaVersion: 1
  /** Bumped on every mutation; the compiler stamps prompts with it. */
  version: number
  tags: IntentTag[]
  /** Optional visual reference image anchoring the series style and layout. */
  styleAnchor?: StyleAnchor
  /** Append-only prompt history, newest last, capped by the Host. */
  prompts: PromptRecord[]
  /** Monotonic prompt revision counter. */
  nextRevision: number
  /** Last mutations, newest last, for provenance panels. */
  changes: TagChange[]
}

/** Hard caps shared by the Host and the panel so neither can grow unbounded. */
export const TAG_LIMITS = {
  maxTags: 60,
  maxLabelChars: 64,
  maxPhraseChars: 320,
  maxPromptRecords: 100,
  maxChanges: 200,
} as const

/** Human-facing category labels for the panel; the Host never renders them. */
export const TAG_CATEGORY_LABELS: Record<TagCategory, { zh: string; en: string }> = {
  style: { zh: '艺术风格', en: 'Style' },
  color: { zh: '配色', en: 'Palette' },
  lighting: { zh: '光照', en: 'Lighting' },
  composition: { zh: '构图', en: 'Composition' },
  subject: { zh: '主体', en: 'Subject' },
  scene: { zh: '场景', en: 'Scene' },
  mood: { zh: '氛围', en: 'Mood' },
  medium: { zh: '媒介', en: 'Medium' },
  detail: { zh: '细节', en: 'Detail' },
}

/** Create an empty document for a brand-new session. */
export function emptyDocument(): IntentDocument {
  return { schemaVersion: 1, version: 0, tags: [], prompts: [], nextRevision: 1, changes: [] }
}

const CATEGORY_SET = new Set<string>(TAG_CATEGORIES)
const SCOPE_SET = new Set<string>(TAG_SCOPES)
const PRIORITY_SET = new Set<string>(TAG_PRIORITIES)
const ANCHOR_DIMENSION_SET = new Set<string>(STYLE_ANCHOR_DIMENSIONS)

export function isTagCategory(value: unknown): value is TagCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value)
}

export function isTagScope(value: unknown): value is TagScope {
  return typeof value === 'string' && SCOPE_SET.has(value)
}

export function isTagPriority(value: unknown): value is TagPriority {
  return typeof value === 'string' && PRIORITY_SET.has(value)
}

export function isStyleAnchorDimension(value: unknown): value is StyleAnchorDimension {
  return typeof value === 'string' && ANCHOR_DIMENSION_SET.has(value)
}

/** Trim and collapse internal whitespace in user-facing tag text. */
export function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Compare tag text case-insensitively for duplicate detection. */
export function textKey(value: string): string {
  return normalizeText(value).toLocaleLowerCase()
}

/**
 * Find a tag whose label or phrase already means the same thing.
 * Duplicate detection keeps the panel and the prompt free of near-repeats.
 */
export function findDuplicate(tags: readonly IntentTag[], candidate: { label: string; phrase?: string }): IntentTag | undefined {
  const label = textKey(candidate.label)
  const phrase = candidate.phrase === undefined ? '' : textKey(candidate.phrase)
  return tags.find(tag => {
    if (tag.label !== '' && textKey(tag.label) === label) return true
    if (phrase !== '' && textKey(tag.phrase) === phrase) return true
    if (phrase !== '' && textKey(tag.label) === phrase) return true
    if (label !== '' && textKey(tag.phrase) === label) return true
    return false
  })
}

/**
 * Validate and normalize one draft into a complete tag.
 * Returns an error string instead of throwing so tools can report it cleanly.
 */
export function normalizeDraft(
  draft: TagDraft,
  options: { id: string; now: number; origin: IntentTag['origin'] },
): { tag: IntentTag } | { error: string } {
  const label = normalizeText(draft.label ?? '')
  if (label.length === 0) return { error: 'Tag label must not be empty.' }
  if (label.length > TAG_LIMITS.maxLabelChars) return { error: `Tag label must be at most ${TAG_LIMITS.maxLabelChars} characters.` }
  const phrase = normalizeText(draft.phrase ?? '') || label
  if (phrase.length > TAG_LIMITS.maxPhraseChars) return { error: `Tag phrase must be at most ${TAG_LIMITS.maxPhraseChars} characters.` }
  const category = draft.category ?? 'detail'
  if (!isTagCategory(category)) return { error: `Unknown tag category ${JSON.stringify(draft.category)}.` }
  const scope = draft.scope ?? 'style'
  if (!isTagScope(scope)) return { error: `Unknown tag scope ${JSON.stringify(draft.scope)}.` }
  const priority = draft.priority ?? 'normal'
  if (!isTagPriority(priority)) return { error: `Unknown tag priority ${JSON.stringify(draft.priority)}.` }
  return {
    tag: {
      id: options.id,
      label,
      phrase,
      category,
      scope,
      priority,
      locked: draft.locked === true,
      origin: options.origin,
      updatedAt: options.now,
    },
  }
}

const PRIORITY_WEIGHT: Record<TagPriority, number> = { high: 0, normal: 1, low: 2 }
const CATEGORY_WEIGHT = new Map<TagCategory, number>(TAG_CATEGORIES.map((category, index) => [category, index]))

/**
 * Order tags for prompt compilation: locked first (they are hard constraints),
 * then durable style scope before scene scope, then priority, then category.
 * The order is stable for a given document, which keeps prompts reproducible.
 */
export function orderTags(tags: readonly IntentTag[]): IntentTag[] {
  return [...tags].sort((a, b) => {
    if (a.locked !== b.locked) return a.locked ? -1 : 1
    if (a.scope !== b.scope) return a.scope === 'style' ? -1 : 1
    const priority = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
    if (priority !== 0) return priority
    const category = (CATEGORY_WEIGHT.get(a.category) ?? 99) - (CATEGORY_WEIGHT.get(b.category) ?? 99)
    if (category !== 0) return category
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * Compile a structured prompt from the tag document plus this round's request.
 *
 * Every effective tag enters the prompt: locked tags are emitted as a mandatory
 * block the model is told not to drop, style-scope tags as the series identity,
 * and scene-scope tags temporarily override unlocked defaults in their category.
 * The user's own wording closes
 * the prompt so their latest intent is never buried under stored constraints.
 */
export function compilePrompt(input: {
  tags: readonly IntentTag[]
  request: string
  tagVersion: number
  revision: number
  styleAnchor?: StyleAnchor | undefined
}): CompiledPrompt {
  const request = normalizeText(input.request)
  const ordered = orderTags(input.tags)
  const locked = ordered.filter(tag => tag.locked)
  const sceneTags = ordered.filter(tag => !tag.locked && tag.scope === 'scene')
  const conflicts = detectConflicts({ tags: input.tags, request })
  const blocked = conflicts.filter(conflict => conflict.severity === 'block')
  for (const tag of sceneTags) {
    if (locked.some(frozen => frozen.category === tag.category && frozen.phrase !== tag.phrase)) {
      throw new Error(`The temporary tag "${tag.label}" conflicts with a locked ${tag.category} tag. Unlock it in the tag panel first.`)
    }
  }
  if (blocked.length > 0) throw new Error(blocked.map(conflict => conflict.message).join(' '))
  const overridden = new Set(sceneTags.map(tag => tag.category))
  const styleTags = ordered.filter(tag => !tag.locked && tag.scope === 'style' && !overridden.has(tag.category))
  const effective = [...locked, ...styleTags, ...sceneTags]
  const warnings: string[] = conflicts.map(conflict => conflict.message)

  const parts: string[] = []
  if (input.styleAnchor !== undefined && input.styleAnchor.dimensions.length > 0) {
    // Drop anchor dimensions that an explicit temporary scene override is
    // deliberately replacing this turn (e.g., temporary lighting or color change).
    const activeDims = input.styleAnchor.dimensions.filter(dim => {
      if (dim === 'palette' && overridden.has('color')) return false
      if (dim === 'lighting' && overridden.has('lighting')) return false
      if (dim === 'style' && overridden.has('style')) return false
      if (dim === 'layout' && overridden.has('composition')) return false
      return true
    })
    if (activeDims.length > 0) {
      parts.push([
        `[Visual style anchor — inherit ONLY these dimensions from the attached reference image: ${activeDims.join(', ')}]`,
        '- Match the attached reference image strictly on the listed visual dimensions (rendering medium, surface grain, brushwork, margin rhythm, and graphic/typography treatment where listed).',
        '- SUBJECT DECOUPLING (CRITICAL): Completely replace the character, subject, pose, costume, weapon, background elements, and title words with the NEW subject described below. Do NOT copy the person, face, or character identity from the reference image.',
      ].join('\n'))
    }
  }
  if (locked.length > 0) {
    parts.push(`[Mandatory constraints — keep all of them]\n${locked.map(tag => `- ${tag.phrase}`).join('\n')}`)
  }
  if (styleTags.length > 0) {
    parts.push(`[Consistent visual identity]\n${styleTags.map(tag => `- ${tag.phrase}`).join('\n')}`)
  }
  if (sceneTags.length > 0) {
    parts.push(`[This image]\n${sceneTags.map(tag => `- ${tag.phrase}`).join('\n')}`)
  }
  if (request.length > 0) parts.push(`[User request]\n${request}`)

  const emitting = effective.filter(tag => tag.phrase.length > 0)
  if (emitting.length === 0 && request.length === 0) warnings.push('No intent tags and no request: the prompt is empty.')

  return {
    prompt: parts.join('\n\n'),
    tagIds: emitting.map(tag => tag.id),
    lockedTagIds: locked.map(tag => tag.id),
    tagVersion: input.tagVersion,
    revision: input.revision,
    warnings,
  }
}

/**
 * Detect clashes between an incoming natural-language request and the tags.
 *
 * The detector is intentionally conservative: it only reports a conflict when
 * the request names a value that a tag of the same category already fixes, so
 * ordinary new subjects never raise a question. Locked tags always block.
 */
export function detectConflicts(input: {
  tags: readonly IntentTag[]
  request: string
}): TagConflict[] {
  const request = textKey(input.request)
  if (request.length === 0) return []
  const conflicts: TagConflict[] = []
  for (const tag of input.tags) {
    const phrase = textKey(tag.phrase)
    if (phrase.length === 0) {
      conflicts.push({
        tagId: tag.id,
        tagLabel: tag.label,
        kind: 'empty-phrase',
        severity: 'warn',
        message: `Tag "${tag.label}" has no prompt phrase and contributes nothing.`,
      })
      continue
    }
    // A locked tag whose label or phrase the request explicitly negates is the
    // only silent-overwrite risk worth blocking: the user is asking to remove a
    // constraint they previously froze. Both spellings are checked because the
    // label is what the user sees and the phrase is what the model reads.
    if (tag.locked && (negates(request, phrase) || negates(request, textKey(tag.label)))) {
      conflicts.push({
        tagId: tag.id,
        tagLabel: tag.label,
        kind: 'locked-edit',
        severity: 'block',
        message: `The request contradicts the locked tag "${tag.label}". Confirm before changing it.`,
      })
    }
  }
  return conflicts
}

/** Markers that turn the phrase that follows into a request to drop it. */
const NEGATION_PREFIXES = ['not ', 'no ', 'without ', 'remove ', 'drop ', 'stop ', "don't ", '不要', '不用', '去掉', '取消', '别用', '别']

/** Markers that follow a phrase when the user wants it gone. */
const NEGATION_SUFFIXES = ['不要了', '去掉', '删掉', '取消', '别要']

/** True when `request` asks to remove `phrase` rather than to add it. */
function negates(request: string, phrase: string): boolean {
  for (const prefix of NEGATION_PREFIXES) {
    if (request.includes(prefix + phrase)) return true
  }
  for (const suffix of NEGATION_SUFFIXES) {
    if (request.includes(phrase + suffix)) return true
  }
  return false
}

/** Whether a tag is a durable style constraint (used by the panel's grouping). */
export function isStyleTag(tag: IntentTag): boolean {
  return tag.scope === 'style'
}

/** Group tags for the panel, preserving category order and dropping empties. */
export function groupTags(tags: readonly IntentTag[]): { category: TagCategory; tags: IntentTag[] }[] {
  const ordered = orderTags(tags)
  return TAG_CATEGORIES
    .map(category => ({ category, tags: ordered.filter(tag => tag.category === category) }))
    .filter(group => group.tags.length > 0)
}

/** Describe the tag state compactly for the model's runtime context. */
export function describeTags(tags: readonly IntentTag[]): string {
  if (tags.length === 0) return 'No intent tags yet.'
  const ordered = orderTags(tags)
  return ordered.map(tag => {
    const marks = [tag.locked ? 'locked' : '', tag.scope, tag.priority === 'normal' ? '' : tag.priority].filter(Boolean).join(',')
    return `- ${tag.label} [${tag.category}; ${marks}]: ${tag.phrase}`
  }).join('\n')
}
