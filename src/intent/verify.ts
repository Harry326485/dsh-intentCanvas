/**
 * IntentCanvas post-generation user checklist (E1).
 *
 * The tag compiler guarantees the *prompt* carries every active constraint,
 * but the image model may still quietly resurrect a replaced subject or leak
 * last round's lighting. Who decides whether the picture honours the user's
 * intent? The user — that is the premise of this project. Judging images
 * with another model is deliberately NOT done here: it would hand the
 * judgement back to a model and make the evaluation circular.
 *
 * So this module only does the bookkeeping around the human judgement:
 *
 *   build a checklist from the tag snapshot → show it beside the generated
 *   image → the user marks each item met / unmet (or leaves it unmarked) →
 *   the marks are stored on the prompt revision as a `UserReview` → if the
 *   user asks for a fix, `buildCorrectivePrompt` assembles a regeneration
 *   prompt naming only the items THEY marked unmet.
 *
 * Nothing here grades an image, calls a provider, or triggers a
 * regeneration. Regeneration stays a user/agent action through the normal
 * generation flow.
 */
import { textKey, type IntentTag } from './model.js'

/** The kinds of claim a checklist item makes about the image. */
export const CHECK_KINDS = [
  'subject-present',
  'subject-absent',
  'scene',
  'lighting',
  'style',
  'no-text',
  'single-image',
] as const
export type CheckKind = typeof CHECK_KINDS[number]

/** One checkable claim derived from the active intent tags. */
export interface CheckItem {
  /** Stable id, unique inside one checklist: `check-<kind>-<tagId>`. */
  id: string
  kind: CheckKind
  /** Human-facing statement of what must hold, in both panel languages. */
  description: { zh: string; en: string }
  /** The tag this item was derived from, when it came from a tag. */
  tagId?: string
  /** The tag's prompt phrase, for corrective prompts and audit. */
  phrase?: string
  /** True when the source tag is locked (a hard constraint). */
  locked: boolean
  /** True for scene-scope items that apply to this image only. */
  oneShot: boolean
}

/** A subject that must no longer appear (replaced earlier in the series). */
export interface AbsentSubject {
  label: string
  phrase?: string
}

/** How the user marked one checklist item. Unmarked items are simply absent. */
export type ReviewMark = 'met' | 'unmet'

/** One user-supplied mark on one checklist item. */
export interface ItemReview {
  itemId: string
  mark: ReviewMark
}

/**
 * The user's review of one generated image, stored beside the prompt record.
 * Only items the user explicitly marked appear in `marks`; everything else
 * is unmarked and never feeds a corrective prompt.
 */
export interface UserReview {
  checklist: CheckItem[]
  marks: ItemReview[]
  /** Item ids the user marked unmet (derived from `marks`, kept for panels). */
  unmetItemIds: string[]
  /** When the user submitted this review (ms epoch, supplied by the caller). */
  reviewedAt: number
}

/** Phrases that mark a tag as a "no text in the image" hard constraint. */
const NO_TEXT_PATTERN = /no text|no letters|no captions|no watermark|无文字|不要文字|没有文字/

/** Phrases that mark a tag as an explicit exclusion ("no X", 不要X). */
function exclusionTarget(tag: IntentTag): string | undefined {
  const label = tag.label.trim()
  if (/^(不要|没有|无)/.test(label) && label.length > 1) return label
  const phrase = textKey(tag.phrase)
  if (phrase.startsWith('no ') && !NO_TEXT_PATTERN.test(phrase)) return tag.phrase
  return undefined
}

function describe(kind: CheckKind, tag: IntentTag): { zh: string; en: string } {
  switch (kind) {
    case 'subject-present': return { zh: `画面中应出现主体「${tag.label}」`, en: `The image must show the subject "${tag.label}"` }
    case 'scene': return { zh: `场景应为「${tag.label}」`, en: `The scene must be "${tag.label}"` }
    case 'lighting': return { zh: `光线应为「${tag.label}」`, en: `The lighting must be "${tag.label}"` }
    case 'style': return { zh: `应保持「${tag.label}」`, en: `The image must keep "${tag.label}"` }
    default: return { zh: `应满足「${tag.label}」`, en: `The image must satisfy "${tag.label}"` }
  }
}

/**
 * Build the user checklist for one generation: what this image was supposed
 * to satisfy, derived from the tags that produced it.
 *
 * Sources, in order: the effective tag snapshot (subject/scene/lighting/style
 * items, locked tags always included), subjects replaced earlier in the
 * series (absence items — the classic stale-state failure), explicit
 * exclusion tags, and the standing hard constraints (no text when a no-text
 * tag is active, and always: a single image, never a collage or grid).
 */
export function buildChecklist(input: {
  tags: readonly IntentTag[]
  replacedSubjects?: readonly AbsentSubject[]
}): CheckItem[] {
  const items: CheckItem[] = []
  const seen = new Set<string>()
  const push = (item: CheckItem) => {
    if (seen.has(item.id)) return
    seen.add(item.id)
    items.push(item)
  }

  for (const tag of input.tags) {
    if (NO_TEXT_PATTERN.test(textKey(tag.phrase)) || NO_TEXT_PATTERN.test(tag.label)) {
      push({
        id: `check-no-text-${tag.id}`,
        kind: 'no-text',
        description: { zh: '画面中不应出现任何文字、字母或水印', en: 'The image must contain no text, letters or watermark' },
        tagId: tag.id, phrase: tag.phrase, locked: tag.locked, oneShot: false,
      })
      continue
    }
    const excluded = exclusionTarget(tag)
    if (excluded !== undefined) {
      push({
        id: `check-absent-tag-${tag.id}`,
        kind: 'subject-absent',
        description: { zh: `画面中不应出现「${excluded}」`, en: `The image must not contain "${excluded}"` },
        tagId: tag.id, phrase: tag.phrase, locked: tag.locked, oneShot: tag.scope === 'scene',
      })
      continue
    }
    const kind: CheckKind | undefined =
      tag.category === 'subject' ? 'subject-present'
        : tag.category === 'scene' ? 'scene'
          : tag.category === 'lighting' ? 'lighting'
            : 'style'
    push({
      id: `check-${kind}-${tag.id}`,
      kind,
      description: describe(kind, tag),
      tagId: tag.id, phrase: tag.phrase, locked: tag.locked, oneShot: tag.scope === 'scene',
    })
  }

  for (const absent of input.replacedSubjects ?? []) {
    const key = textKey(absent.phrase ?? absent.label)
    if (key.length === 0) continue
    push({
      id: `check-absent-${key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'subject'}`,
      kind: 'subject-absent',
      description: { zh: `画面中不应再出现已替换的主体「${absent.label}」`, en: `The replaced subject "${absent.label}" must no longer appear` },
      ...(absent.phrase === undefined ? {} : { phrase: absent.phrase }),
      locked: false, oneShot: false,
    })
  }

  push({
    id: 'check-single-image',
    kind: 'single-image',
    description: { zh: '应为单幅完整画面，不是拼图、多格或分镜', en: 'The result must be one single image, not a collage, grid or multi-panel layout' },
    locked: true, oneShot: false,
  })
  return items
}

/**
 * Assemble a `UserReview` from the marks the user submitted.
 *
 * `marks` may be a list of `{ itemId, mark }` or an id→mark record. Ids that
 * are not on the checklist are dropped, a repeated id keeps its last mark,
 * and items the user never touched stay unmarked. `unmetItemIds` is derived
 * here so panels never recompute it inconsistently.
 */
export function createUserReview(input: {
  checklist: readonly CheckItem[]
  marks: readonly ItemReview[] | Readonly<Record<string, ReviewMark>>
  reviewedAt: number
}): UserReview {
  const known = new Set(input.checklist.map(item => item.id))
  const entries: ItemReview[] = Array.isArray(input.marks)
    ? [...input.marks]
    : Object.entries(input.marks as Readonly<Record<string, ReviewMark>>).map(([itemId, mark]) => ({ itemId, mark }))
  const byId = new Map<string, ReviewMark>()
  for (const entry of entries) {
    if (!known.has(entry.itemId)) continue
    if (entry.mark !== 'met' && entry.mark !== 'unmet') continue
    byId.set(entry.itemId, entry.mark)
  }
  const marks = input.checklist
    .filter(item => byId.has(item.id))
    .map(item => ({ itemId: item.id, mark: byId.get(item.id)! }))
  return {
    checklist: [...input.checklist],
    marks,
    unmetItemIds: marks.filter(mark => mark.mark === 'unmet').map(mark => mark.itemId),
    reviewedAt: input.reviewedAt,
  }
}

/** The checklist items the user marked unmet, in checklist order. */
export function unmetItemsOf(checklist: readonly CheckItem[], review: UserReview): CheckItem[] {
  const unmet = new Set(review.unmetItemIds)
  return checklist.filter(item => unmet.has(item.id))
}

/** The corrective instruction for one user-marked unmet item. */
export function correctionFor(item: CheckItem): string {
  const target = item.phrase ?? item.description.en
  switch (item.kind) {
    case 'subject-absent': return `Remove completely, do not draw at all: ${target}.`
    case 'subject-present': return `The image must clearly show: ${target}.`
    case 'scene': return `Set the scene to: ${target}.`
    case 'lighting': return `Use exactly this lighting: ${target}.`
    case 'style': return `Restore and keep: ${target}.`
    case 'no-text': return 'Remove all text, letters, captions and watermarks from the image.'
    case 'single-image': return 'Produce one single full-frame image only — no collage, no grid, no multiple panels.'
  }
}

/**
 * Assemble the corrective prompt for a user-requested regeneration: the
 * compiled prompt stays the base verbatim (it already encodes every
 * constraint), and a closing block names only the items the USER marked
 * unmet, so the model spends its attention on the fix they asked for.
 * Met and unmarked items never appear; unknown ids are ignored; with no
 * unmet items the compiled prompt is returned unchanged. This function only
 * builds a string — sending it is the user's/agent's decision.
 */
export function buildCorrectivePrompt(
  compiledPrompt: string,
  checklist: readonly CheckItem[],
  unmetItemIds: readonly string[],
): string {
  const unmet = new Set(unmetItemIds)
  const failed = checklist.filter(item => unmet.has(item.id))
  if (failed.length === 0) return compiledPrompt
  const block = failed.map(item => `- ${correctionFor(item)}`).join('\n')
  return `${compiledPrompt}\n\n[Corrective regeneration — requested by the user: the previous image did not meet these items; fix only these, keep everything else]\n${block}`
}
