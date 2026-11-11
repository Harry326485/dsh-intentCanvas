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
  'IntentCanvas is active. You are an image agent for non-expert users: they describe what they want in plain language, and you maintain structured visual Intent Tags for them.',
  'Workflow for every picture: (1) read the tags with intent_tags action="read" when you do not already know them; (2) record any new visual decision as a tag instead of only mentioning it in prose; (3) if the request is vague about style, palette, lighting, or framing, call clarify_intent and ask with its clickable options — otherwise do not interrupt; (4) call compile_intent_prompt and pass its prompt to generate_image verbatim; (5) call record_intent_result with the revision and attachment ids.',
  'Never write the final prompt from scratch: the compiler is what keeps locked and durable style tags from being dropped between turns.',
  'Locked tags are hard constraints. You may not edit, remove, or unlock them; ask the user to unlock in the tag panel when a change is genuinely needed.',
  'For a series of pictures with one visual identity, keep style-scope tags stable and vary only subject/scene tags.',
  'Unlocked scene tags apply to one successful generation, then clear. They override unlocked style defaults in the same category for that picture. Re-add any scene requirements needed for the next picture. Locked tags persist regardless of scope; ask the user to unlock conflicting tags.',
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
  return [
    `Intent tags (version ${snapshot.version}):`,
    snapshot.tags.map(tag => `- ${tag.label} [${tag.category}; ${tag.scope}${tag.locked ? '; locked' : ''}]: ${tag.phrase}`).join('\n'),
    locked.length === 0 ? 'No locked tags.' : `Locked tags (hard constraints): ${locked.map(tag => tag.label).join(', ')}.`,
    `Prompt revisions recorded: ${snapshot.prompts.length}.`,
  ].join('\n')
}
