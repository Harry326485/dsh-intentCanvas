/**
 * Guided clarification for non-expert users.
 *
 * The rules here decide *whether* to ask and *what* to offer. They are pure so
 * an HCI study can reproduce exactly which prompt a participant saw. The
 * guiding principle is to ask only about decisions that materially change the
 * picture, offer clickable options instead of blank questions, and never ask
 * about something a tag already fixes.
 */
import { TAG_CATEGORIES, type IntentTag, type TagCategory, type TagDraft, type TagScope } from './model.js'

/** One clickable option in a clarification card. */
export interface ClarifyOption {
  /** Short label shown on the chip. */
  label: string
  /** The tag this option would create when chosen. */
  tag: TagDraft
}

/** One clarification question with its clickable options. */
export interface ClarifyQuestion {
  /** Stable id echoed back by the UI and the model. */
  id: string
  /** The question text, already localized by the caller's locale. */
  question: string
  /** Category the answer lands in, used to avoid asking twice. */
  category: TagCategory
  options: ClarifyOption[]
}

/** The decision the guidance engine returns for one user turn. */
export interface ClarifyDecision {
  /** True when at least one question is worth asking now. */
  shouldAsk: boolean
  questions: ClarifyQuestion[]
  /** Why the engine decided this, for HCI logs and debugging. */
  reason: string
}

/** Minimum distinct style-ish tags before the agent may generate silently. */
export const READY_STYLE_TAGS = 2

/** Categories whose absence makes an image's look ambiguous. */
const ASKABLE: readonly TagCategory[] = ['style', 'color', 'lighting', 'composition']

const QUESTION_BANK: Record<string, { zh: string; en: string; options: ClarifyOption[] }> = {
  style: {
    zh: '想要哪种视觉风格？',
    en: 'Which visual style do you want?',
    options: [
      { label: '水彩', tag: { label: '水彩', phrase: 'watercolor painting', category: 'style', scope: 'style' } },
      { label: '扁平插画', tag: { label: '扁平插画', phrase: 'flat vector illustration', category: 'style', scope: 'style' } },
      { label: '写实摄影', tag: { label: '写实摄影', phrase: 'photorealistic photograph', category: 'style', scope: 'style' } },
      { label: '3D 渲染', tag: { label: '3D 渲染', phrase: '3D rendered', category: 'style', scope: 'style' } },
    ],
  },
  color: {
    zh: '配色偏好？',
    en: 'Which palette?',
    options: [
      { label: '莫兰迪', tag: { label: '莫兰迪配色', phrase: 'muted Morandi color palette', category: 'color', scope: 'style' } },
      { label: '高饱和', tag: { label: '高饱和', phrase: 'vivid saturated colors', category: 'color', scope: 'style' } },
      { label: '黑白', tag: { label: '黑白', phrase: 'monochrome black and white', category: 'color', scope: 'style' } },
      { label: '暖色调', tag: { label: '暖色调', phrase: 'warm color palette', category: 'color', scope: 'style' } },
    ],
  },
  lighting: {
    zh: '光线氛围？',
    en: 'Which lighting?',
    options: [
      { label: '柔和光', tag: { label: '柔和光', phrase: 'soft diffused lighting', category: 'lighting', scope: 'style' } },
      { label: '黄金时刻', tag: { label: '黄金时刻', phrase: 'golden hour lighting', category: 'lighting', scope: 'style' } },
      { label: '逆光', tag: { label: '逆光', phrase: 'backlit silhouette', category: 'lighting', scope: 'style' } },
      { label: '霓虹光', tag: { label: '霓虹光', phrase: 'neon lighting', category: 'lighting', scope: 'style' } },
    ],
  },
  composition: {
    zh: '画面怎么取景？',
    en: 'How should it be framed?',
    options: [
      { label: '特写', tag: { label: '特写', phrase: 'close-up shot', category: 'composition', scope: 'scene' } },
      { label: '中心构图', tag: { label: '中心构图', phrase: 'centered composition', category: 'composition', scope: 'style' } },
      { label: '全景', tag: { label: '全景', phrase: 'wide establishing shot', category: 'composition', scope: 'scene' } },
    ],
  },
}

/** Localize one question bank entry. */
export function localizedQuestion(
  category: TagCategory,
  locale: string,
): { question: string; options: ClarifyOption[] } | undefined {
  const entry = QUESTION_BANK[category]
  if (entry === undefined) return undefined
  return {
    question: locale.toLowerCase().startsWith('en') ? entry.en : entry.zh,
    options: entry.options,
  }
}

/**
 * Decide whether this turn needs clarification.
 *
 * - A turn with no style-ish tag at all is too ambiguous to draw.
 * - A turn with only one style tag asks a single follow-up (the highest-value
 *   missing category), not a questionnaire.
 * - Once the style identity is established, the agent generates without
 *   asking, which is what makes continued series generation feel fluid.
 * - Locked tags never trigger a question; they are settled decisions.
 */
export function decideClarification(input: {
  tags: readonly IntentTag[]
  request: string
  locale?: string
}): ClarifyDecision {
  const locale = input.locale ?? 'zh'
  // Locked tags count toward the identity: the user has settled them, so they
  // must never trigger a question, but they must also satisfy the "is this
  // specific enough to draw" test. Excluding them entirely would make one
  // locked style tag look like no style at all.
  const settled = input.tags.filter(tag => tag.scope === 'style')
  const present = new Set(settled.map(tag => tag.category))

  if (settled.length === 0) {
    const bank = localizedQuestion('style', locale)
    if (bank === undefined) return { shouldAsk: false, questions: [], reason: 'No style vocabulary available.' }
    return {
      shouldAsk: true,
      questions: [{ id: 'style', category: 'style', question: bank.question, options: bank.options }],
      reason: 'No style constraint yet: the result would be arbitrary.',
    }
  }
  // Only ask about a gap the user has not already decided. A gap that any
  // settled tag covers is closed, and re-asking a locked one would contradict
  // the lock. Two settled tags are enough identity to draw without a question.
  if (settled.length === 1) {
    const missing = ASKABLE.find(category => !present.has(category))
    if (missing === undefined) return { shouldAsk: false, questions: [], reason: 'Style identity is specific enough.' }
    const bank = localizedQuestion(missing, locale)
    if (bank === undefined) return { shouldAsk: false, questions: [], reason: 'No question for the missing category.' }
    return {
      shouldAsk: true,
      questions: [{ id: missing, category: missing, question: bank.question, options: bank.options }],
      reason: `Only one style tag: "${missing}" is still open and changes the result a lot.`,
    }
  }
  return {
    shouldAsk: false,
    questions: [],
    reason: 'Enough style constraints are present; generate without interrupting.',
  }
}

/** Every askable category, exported so the panel can offer manual refinement. */
export function askableCategories(): readonly TagCategory[] {
  return ASKABLE
}

/** All categories in display order, for panel grouping and pickers. */
export function allCategories(): readonly TagCategory[] {
  return TAG_CATEGORIES
}

/** Default scope for a category, used when the user adds a tag by hand. */
export function defaultScopeFor(category: TagCategory): TagScope {
  return category === 'subject' || category === 'scene' ? 'scene' : 'style'
}
