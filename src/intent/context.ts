/**
 * Runtime context that keeps the model anchored to the tag state.
 *
 * A few lines per request, not a second prompt: the tag digest, the last
 * compiled revision, and the one rule that matters (locked tags are hard
 * constraints, and every prompt goes through the compiler).
 */
import type { IntentService } from './service.js'

/** The static instruction block for IntentCanvas sessions. */
export const INTENT_RULES = [
  'IntentCanvas is active. You are an image agent for non-expert users: they describe what they want in plain language, and you maintain structured visual Intent Tags and an optional Visual Style Anchor for them.',
  'Workflow for every picture: (1) read the tags with intent_tags action="read" when you do not already know them; (2) record new visual decisions with intent_tags action="addMany" (batch all initial tags in ONE call) or action="add" instead of only mentioning them in prose; (3) if the request is vague about style, palette, lighting, or framing, call clarify_intent and ask with its clickable options — otherwise do not interrupt; (4) call compile_intent_prompt and pass its prompt to generate_image verbatim; (5) call record_intent_result with the revision and attachment ids.',
  'Visual Style Anchor for series: after generating the first image that establishes a series visual identity, pin its attachmentId with intent_tags action="setStyleAnchor" (e.g., dimensions ["style","palette","lighting","layout","typography"]). On subsequent images in the series, generate_image automatically passes that reference image with subject-decoupling instructions so every new character/subject shares the exact rendering medium, palette, brushwork, layout, and typography rhythm.',
  'Never write the final prompt from scratch: the compiler is what keeps locked and durable style tags (plus the visual style anchor) from being dropped between turns.',
  'Locked tags and locked style anchors are hard constraints. You may not edit, remove, or unlock them; ask the user to unlock in the tag panel when a change is genuinely needed.',
  'For a series of pictures with one visual identity, keep style-scope tags and the style anchor stable and vary only subject/scene tags.',
  'Unlocked scene tags apply to one successful generation, then clear. They override unlocked style defaults (and matching style-anchor dimensions) in the same category for that picture. Re-add any scene requirements needed for the next picture. Locked tags persist regardless of scope; ask the user to unlock conflicting tags.',
  'Keep replies short: say what changed in the tags, not how prompt engineering works.',
].join('\n')

/**
 * Resolve the session behind an assembly scope.
 *
 * `systemPrompt.context` receives the agent as its scope key, so the digest can
 * stay per-session instead of leaking one conversation's tags into another.
 */
export function sessionIdFromScope(scope: unknown): string | undefined {
  if (typeof scope !== 'object' || scope === null) return undefined
  const id = (scope as { id?: unknown }).id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Build the per-request tag digest, or a hint when the session has none. */
export function intentSystemContext(service: IntentService, sessionId: string | undefined): string {
  if (sessionId === undefined) return ''
  // The prompt context is synchronous, so it reads the last snapshot this
  // service has already loaded for the session instead of awaiting disk. The
  // panel, the tools, and the compiler all write through the same service, so
  // the cached copy is the state the model is about to work from.
  const snapshot = service.cachedSnapshot(sessionId)
  if (snapshot === undefined) return 'Intent tags: not loaded yet; call intent_tags action="read" before drawing.'
  if (snapshot.tags.length === 0) return 'Intent tags: none yet. Establish the visual identity before the first image.'
  const locked = snapshot.tags.filter(tag => tag.locked)
  const anchorLine = snapshot.styleAnchor === undefined
    ? []
    : [`Visual style anchor: ${snapshot.styleAnchor.attachmentId} (inherit: ${snapshot.styleAnchor.dimensions.join(', ')}; ${snapshot.styleAnchor.locked ? 'locked' : 'unlocked'}${snapshot.styleAnchor.label ? `; ${snapshot.styleAnchor.label}` : ''}).`]
  return [
    `Intent tags (version ${snapshot.version}):`,
    snapshot.tags.map(tag => `- ${tag.label} [${tag.category}; ${tag.scope}${tag.locked ? '; locked' : ''}]: ${tag.phrase}`).join('\n'),
    locked.length === 0 ? 'No locked tags.' : `Locked tags (hard constraints): ${locked.map(tag => tag.label).join(', ')}.`,
    ...anchorLine,
    `Prompt revisions recorded: ${snapshot.prompts.length}.`,
  ].join('\n')
}
