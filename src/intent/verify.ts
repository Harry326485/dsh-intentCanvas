/**
 * IntentCanvas post-generation verification (E1).
 *
 * The tag compiler guarantees the *prompt* carries every active constraint,
 * but nothing used to check that the generated *image* honours them: a model
 * could quietly resurrect a replaced subject or leak last round's lighting and
 * the user became the quality inspector. This module closes that loop:
 *
 *   build a checklist from the tag snapshot → ask a vision checker to grade
 *   the image item by item → on any failure, regenerate once with a corrective
 *   prompt that names only the failed items → deliver, with any still-unmet
 *   items stated explicitly instead of silently passing.
 *
 * The module is pure and provider-agnostic, like `model.ts`: a `VisionChecker`
 * is injected, so the host can plug in DashScope/Google/host vision later, and
 * tests use the deterministic mock checker below. Nothing here does network
 * I/O, and malformed checker output can never throw — unknown items are
 * dropped and unreported items degrade to `unsure`.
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

/** One verifiable claim derived from the active intent tags. */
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

export type VerdictStatus = 'pass' | 'fail' | 'unsure'

/** One graded checklist item. */
export interface ItemVerdict {
  itemId: string
  status: VerdictStatus
  /** Short checker-supplied justification; empty when the item was unreported. */
  evidence: string
}

/** Minimal image handle handed to a vision checker. */
export interface ImageRef {
  /** Attachment id inside the host, when the image is already stored. */
  attachmentId?: string
  /** Fetchable URI, when the checker works on URLs. */
  uri?: string
  /** Display label for logs. */
  label?: string
}

/**
 * A vision checker grades one image against a checklist.
 * Implementations may return parsed verdicts, a raw model payload (object or
 * JSON string) — everything is funnelled through `parseVerdicts` — or throw,
 * which the orchestrator degrades to all-`unsure`.
 */
export type VisionChecker = (input: {
  image: ImageRef
  checklist: readonly CheckItem[]
}) => Promise<unknown>

/** Hard cap on corrective regenerations per generation. */
export const MAX_CORRECTIVE_REGENERATIONS = 1

/** What one verification round produced. */
export interface VerificationRound {
  image: ImageRef
  verdicts: ItemVerdict[]
}

/** The full verification record stored beside the prompt record. */
export interface VerificationRecord {
  checklist: CheckItem[]
  rounds: VerificationRound[]
  /** How many corrective regenerations were spent (0..MAX). */
  regenerations: number
  /** Item ids still failing on the delivered image. */
  unmetItemIds: string[]
  /** Item ids the checker could not judge on the delivered image. */
  unsureItemIds: string[]
  outcome: 'delivered' | 'delivered-after-regeneration' | 'delivered-with-unmet'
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
 * Build the verification checklist for one generation.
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

const STATUS_ALIASES: Record<string, VerdictStatus> = {
  pass: 'pass', passed: 'pass', ok: 'pass', yes: 'pass', true: 'pass',
  fail: 'fail', failed: 'fail', no: 'fail', false: 'fail',
  unsure: 'unsure', uncertain: 'unsure', unknown: 'unsure',
}

/**
 * Parse a vision checker's raw output into one verdict per checklist item.
 *
 * Deliberately forgiving, because the input is model output: accepts an
 * object `{ results: [...] }`, a bare array, or a JSON string of either;
 * entries may use `itemId`/`id` and `status`/`verdict`. Unknown ids are
 * dropped, duplicates keep the first entry, items the checker never
 * mentioned become `unsure`, and any unrecognisable payload yields
 * all-`unsure`. Never throws.
 */
export function parseVerdicts(raw: unknown, checklist: readonly CheckItem[]): ItemVerdict[] {
  let payload: unknown = raw
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload) } catch { payload = undefined }
  }
  const entries: unknown[] = Array.isArray(payload)
    ? payload
    : (typeof payload === 'object' && payload !== null && Array.isArray((payload as { results?: unknown }).results))
      ? (payload as { results: unknown[] }).results
      : []
  const byId = new Map<string, ItemVerdict>()
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = typeof record.itemId === 'string' ? record.itemId : typeof record.id === 'string' ? record.id : undefined
    if (id === undefined || byId.has(id)) continue
    const rawStatus = typeof record.status === 'string' ? record.status : typeof record.verdict === 'string' ? record.verdict : ''
    const status = STATUS_ALIASES[rawStatus.toLocaleLowerCase()] ?? 'unsure'
    byId.set(id, {
      itemId: id,
      status,
      evidence: typeof record.evidence === 'string' ? record.evidence.slice(0, 280) : '',
    })
  }
  return checklist.map(item => byId.get(item.id) ?? { itemId: item.id, status: 'unsure' as const, evidence: '' })
}

/** The corrective instruction for one failed item, used in regen prompts. */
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
 * Assemble the corrective regeneration prompt: the compiled prompt stays the
 * base verbatim (it already encodes every constraint), and a closing block
 * names only the failed items so the model spends its attention on the fix.
 */
export function buildCorrectivePrompt(compiledPrompt: string, failed: readonly CheckItem[]): string {
  if (failed.length === 0) return compiledPrompt
  const block = failed.map(item => `- ${correctionFor(item)}`).join('\n')
  return `${compiledPrompt}\n\n[Corrective regeneration — the previous attempt failed these checks; fix only these, keep everything else]\n${block}`
}

/** Split verdicts into failed / unsure item lists against a checklist. */
export function splitVerdicts(checklist: readonly CheckItem[], verdicts: readonly ItemVerdict[]): { failed: CheckItem[]; unsure: CheckItem[] } {
  const byId = new Map(checklist.map(item => [item.id, item]))
  const failed: CheckItem[] = []
  const unsure: CheckItem[] = []
  for (const verdict of verdicts) {
    const item = byId.get(verdict.itemId)
    if (item === undefined) continue
    if (verdict.status === 'fail') failed.push(item)
    else if (verdict.status === 'unsure') unsure.push(item)
  }
  return { failed, unsure }
}

async function runCheck(check: VisionChecker, image: ImageRef, checklist: readonly CheckItem[]): Promise<ItemVerdict[]> {
  try {
    return parseVerdicts(await check({ image, checklist }), checklist)
  } catch {
    return checklist.map(item => ({ itemId: item.id, status: 'unsure' as const, evidence: '' }))
  }
}

/**
 * The E1 orchestration: check the generated image, regenerate at most
 * `MAX_CORRECTIVE_REGENERATIONS` times with a corrective prompt, and always
 * deliver an image plus an explicit record — still-failing items are named
 * in `unmetItemIds`, never hidden. `unsure` alone never spends a
 * regeneration; it is surfaced on the record for the panel to show.
 */
export async function verifyAndMaybeRegenerate(input: {
  image: ImageRef
  compiledPrompt: string
  checklist: readonly CheckItem[]
  check: VisionChecker
  regenerate: (correctivePrompt: string) => Promise<ImageRef>
}): Promise<{ image: ImageRef; record: VerificationRecord }> {
  const first = await runCheck(input.check, input.image, input.checklist)
  const firstSplit = splitVerdicts(input.checklist, first)
  if (firstSplit.failed.length === 0) {
    return {
      image: input.image,
      record: {
        checklist: [...input.checklist],
        rounds: [{ image: input.image, verdicts: first }],
        regenerations: 0,
        unmetItemIds: [],
        unsureItemIds: firstSplit.unsure.map(item => item.id),
        outcome: 'delivered',
      },
    }
  }

  const correctivePrompt = buildCorrectivePrompt(input.compiledPrompt, firstSplit.failed)
  const regenerated = await input.regenerate(correctivePrompt)
  const second = await runCheck(input.check, regenerated, input.checklist)
  const secondSplit = splitVerdicts(input.checklist, second)
  return {
    image: regenerated,
    record: {
      checklist: [...input.checklist],
      rounds: [
        { image: input.image, verdicts: first },
        { image: regenerated, verdicts: second },
      ],
      regenerations: MAX_CORRECTIVE_REGENERATIONS,
      unmetItemIds: secondSplit.failed.map(item => item.id),
      unsureItemIds: secondSplit.unsure.map(item => item.id),
      outcome: secondSplit.failed.length === 0 ? 'delivered-after-regeneration' : 'delivered-with-unmet',
    },
  }
}

/**
 * A fake image as a descriptor, for the mock checker and offline tests:
 * which checklist targets are visibly present, plus the two hard faults.
 */
export interface MockImageDescriptor {
  /** textKey()s of everything visibly present (subjects, scenes, styles…). */
  present: readonly string[]
  hasText?: boolean
  isCollage?: boolean
}

/**
 * Deterministic mock vision checker: grades a checklist against a descriptor
 * instead of pixels, so the whole E1 loop is testable offline. A descriptor
 * may be fixed or derived from the image ref (e.g. keyed by attachmentId).
 */
export function createMockVisionChecker(
  descriptor: MockImageDescriptor | ((image: ImageRef) => MockImageDescriptor),
): VisionChecker {
  return async ({ image, checklist }) => {
    const scene = typeof descriptor === 'function' ? descriptor(image) : descriptor
    const present = new Set(scene.present.map(textKey))
    const has = (item: CheckItem) => {
      const keys = [item.phrase, item.description.en].filter((value): value is string => value !== undefined).map(textKey)
      return keys.some(key => key.length > 0 && present.has(key))
    }
    return checklist.map(item => {
      let status: VerdictStatus
      switch (item.kind) {
        case 'subject-absent': status = has(item) ? 'fail' : 'pass'; break
        case 'no-text': status = scene.hasText === true ? 'fail' : 'pass'; break
        case 'single-image': status = scene.isCollage === true ? 'fail' : 'pass'; break
        default: status = has(item) ? 'pass' : 'fail'
      }
      return { itemId: item.id, status, evidence: `mock:${status}` }
    })
  }
}
