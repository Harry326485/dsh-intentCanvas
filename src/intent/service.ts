/**
 * IntentCanvas session service.
 *
 * One instance per plugin activation. It owns the per-session documents, the
 * prompt compiler, and the provenance log, and it is the single object the
 * agent tools, the HTTP routes, and the system-prompt context read from. The
 * browser never writes the document directly: it sends the same mutations the
 * tools use, so both paths stay identical.
 */
import { randomUUID } from 'node:crypto'
import {
  compilePrompt,
  describeTags,
  detectConflicts,
  type CompiledPrompt,
  type ConflictSeverity,
  type IntentDocument,
  type IntentTag,
  type PromptRecord,
  type StyleAnchor,
  type TagConflict,
  type TagDraft,
} from './model.js'
import { IntentStore, appendPrompt, appendChange } from './store.js'
import { applyMutation, extractTags, type IntentMutation, type MutationResult } from './operations.js'
import { decideClarification, type ClarifyDecision } from './guidance.js'

/** One snapshot the panel renders; JSON-safe over HTTP. */
export interface IntentSnapshot {
  sessionId: string
  version: number
  tags: IntentTag[]
  styleAnchor?: StyleAnchor
  prompts: PromptRecord[]
  nextRevision: number
  /** The compiled prompt preview for the current tags with an empty request. */
  preview: string
}

/** Dependencies the service needs from the host plugin. */
export interface IntentServiceOptions {
  /** Overrides the DSH home used for persistence (tests point this at a temp dir). */
  home?: string
  /** Maximum prompt records retained per session. */
  maxPromptRecords?: number
  /** Clock, injectable for deterministic tests. */
  now?: () => number
  /** Id factory, injectable for deterministic tests. */
  id?: () => string
}

export class IntentService {
  private readonly store: IntentStore
  private readonly now: () => number
  private readonly newId: () => string
  /** Session id → last loaded document, so reads do not hit disk every step. */
  private readonly cache = new Map<string, IntentDocument>()

  constructor(options: IntentServiceOptions = {}) {
    this.store = new IntentStore(options.home)
    this.now = options.now ?? (() => Date.now())
    this.newId = options.id ?? (() => randomUUID())
  }

  /** Load (and memoize) one session document. */
  async document(sessionId: string): Promise<IntentDocument> {
    const cached = this.cache.get(sessionId)
    if (cached !== undefined) return cached
    const loaded = await this.store.load(sessionId)
    this.cache.set(sessionId, loaded)
    return loaded
  }

  /** Warm the cache so the first prompt context already sees the tags. */
  async prime(sessionId: string): Promise<void> {
    await this.document(sessionId)
  }

  /** Snapshot for the panel and the model's runtime context. */
  async snapshot(sessionId: string): Promise<IntentSnapshot> {
    const document = await this.document(sessionId)
    return {
      sessionId,
      version: document.version,
      tags: document.tags,
      ...(document.styleAnchor === undefined ? {} : { styleAnchor: document.styleAnchor }),
      prompts: document.prompts,
      nextRevision: document.nextRevision,
      preview: this.preview(document),
    }
  }

  /**
   * Apply one mutation and persist it.
   * `force` is only ever set by a user-authorized path (the panel's explicit
   * unlock-then-edit action); the agent tool never passes it.
   */
  async mutate(
    sessionId: string,
    mutation: IntentMutation,
    options: { force?: boolean } = {},
  ): Promise<{ result: MutationResult; document: IntentDocument }> {
    let outcome: MutationResult = { document: await this.document(sessionId), changed: false }
    const document = await this.store.update(sessionId, current => {
      outcome = applyMutation(current, mutation, {
        now: this.now(),
        id: this.newId,
        force: options.force === true,
      })
      return outcome.document
    })
    this.cache.set(sessionId, document)
    return { result: outcome, document }
  }

  /** Drop the memoized copy so the next read comes from disk. */
  invalidate(sessionId: string): void {
    this.cache.delete(sessionId)
  }

  /**
   * Synchronous read of the memoized document, for the prompt context.
   * Returns undefined when this process has not loaded the session yet, which
   * keeps the context honest instead of inventing an empty tag list.
   */
  cachedSnapshot(sessionId: string): IntentSnapshot | undefined {
    const document = this.cache.get(sessionId)
    if (document === undefined) return undefined
    return {
      sessionId,
      version: document.version,
      tags: document.tags,
      ...(document.styleAnchor === undefined ? {} : { styleAnchor: document.styleAnchor }),
      prompts: document.prompts,
      nextRevision: document.nextRevision,
      preview: this.preview(document),
    }
  }

  /** Keep the panel usable so the user can resolve conflicting tags. */
  private preview(document: IntentDocument): string {
    try {
      return compilePrompt({
        tags: document.tags,
        request: '',
        tagVersion: document.version,
        revision: document.nextRevision,
        styleAnchor: document.styleAnchor,
      }).prompt
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  /** Conflicts between a request and the current tags. */
  async conflicts(sessionId: string, request: string): Promise<TagConflict[]> {
    const document = await this.document(sessionId)
    return detectConflicts({ tags: document.tags, request })
  }

  /** Whether the agent should ask a question before drawing. */
  async clarify(sessionId: string, request: string, locale?: string): Promise<ClarifyDecision> {
    const document = await this.document(sessionId)
    return decideClarification({ tags: document.tags, request, ...(locale === undefined ? {} : { locale }) })
  }

  /**
   * Compile the prompt for this turn and record a new prompt revision.
   *
   * The compiled prompt is stored before generation so a failed request still
   * leaves an auditable record; `attachPromptImages` fills in the resulting
   * attachment ids afterwards.
   */
  async compile(
    sessionId: string,
    request: string,
  ): Promise<{ compiled: CompiledPrompt; record: PromptRecord; document: IntentDocument }> {
    let compiled: CompiledPrompt | undefined
    let record: PromptRecord | undefined
    const document = await this.store.update(sessionId, current => {
      compiled = compilePrompt({
        tags: current.tags,
        request,
        tagVersion: current.version,
        revision: current.nextRevision,
        styleAnchor: current.styleAnchor,
      })
      record = {
        revision: current.nextRevision,
        prompt: compiled.prompt,
        tagVersion: current.version,
        tagIds: compiled.tagIds,
        lockedTagIds: compiled.lockedTagIds,
        tags: current.tags.map(tag => ({ ...tag })),
        request,
        createdAt: this.now(),
        ...(current.styleAnchor === undefined ? {} : { styleAnchorAttachmentId: current.styleAnchor.attachmentId }),
      }
      return {
        ...current,
        nextRevision: current.nextRevision + 1,
        prompts: appendPrompt(current, record),
      }
    })
    this.cache.set(sessionId, document)
    if (compiled === undefined || record === undefined) throw new Error('intent-canvas: prompt compilation failed')
    return { compiled, record, document }
  }

  /** Fail before provider work when a prompt is missing, altered or stale. */
  async validateGeneration(sessionId: string | undefined, prompt: string): Promise<PromptRecord> {
    if (sessionId === undefined) throw new Error('IntentCanvas needs a session. Call compile_intent_prompt before generating.')
    const document = await this.document(sessionId)
    const record = [...document.prompts].reverse().find(candidate => candidate.prompt === prompt && candidate.tagVersion === document.version)
    if (record === undefined) throw new Error('Prompt is uncompiled, changed or stale. Call compile_intent_prompt again and pass its prompt unchanged.')
    const checked = compilePrompt({
      tags: document.tags,
      request: record.request,
      tagVersion: document.version,
      revision: record.revision,
      styleAnchor: document.styleAnchor,
    })
    if (checked.prompt !== prompt) throw new Error('Intent tags changed. Call compile_intent_prompt again.')
    return record
  }

  /** Record which attachments a prompt revision produced. */
  async attachPromptImages(sessionId: string, revision: number, attachmentIds: readonly string[]): Promise<void> {
    if (attachmentIds.length === 0) return
    const document = await this.store.update(sessionId, current => {
      const record = current.prompts.find(candidate => candidate.revision === revision)
      if (record === undefined || attachmentIds.length === 0) return current
      const consumed = record.tags.filter(tag => tag.scope === 'scene' && !tag.locked && record.tagIds.includes(tag.id))
      // Do not remove a tag the user changed while generation was in flight.
      const tags = current.tags.filter(tag => !consumed.some(old => JSON.stringify(old) === JSON.stringify(tag)))
      return {
        ...current,
        tags,
        version: current.version + (tags.length === current.tags.length ? 0 : 1),
        changes: consumed.filter(old => !tags.some(tag => tag.id === old.id)).reduce((changes, tag) =>
          appendChange({ ...current, changes }, { action: 'remove', tagId: tag.id, label: tag.label, at: this.now() }), current.changes),
        prompts: current.prompts.map(candidate => candidate.revision === revision
          ? { ...candidate, attachmentIds: [...new Set([...(candidate.attachmentIds ?? []), ...attachmentIds])] }
          : candidate),
      }
    })
    this.cache.set(sessionId, document)
  }

  /**
   * Store the user's E1 checklist review on the prompt revision that
   * produced the image. The host calls this when the user submits their
   * marks (see the TODO in `attachIntentProvenance`); judging the image is
   * the user's, so nothing here grades or regenerates anything.
   */
  async recordReview(
    sessionId: string,
    revision: number,
    review: import('./verify.js').UserReview,
  ): Promise<void> {
    const document = await this.store.update(sessionId, current => ({
      ...current,
      prompts: current.prompts.map(candidate => candidate.revision === revision
        ? { ...candidate, review }
        : candidate),
    }))
    this.cache.set(sessionId, document)
  }

  /** Extract deterministic draft tags from a request (no mutation). */
  suggest(request: string): TagDraft[] {
    return extractTags(request)
  }

  /** The model-facing digest of the current tag state. */
  async digest(sessionId: string): Promise<string> {
    const document = await this.document(sessionId)
    const lines = [describeTags(document.tags)]
    const latest = document.prompts[document.prompts.length - 1]
    if (latest !== undefined) lines.push(`Latest prompt revision: ${latest.revision} (tag version ${latest.tagVersion}).`)
    return lines.join('\n')
  }

  /** Severity of the worst conflict, for a one-line status in the panel. */
  static worstSeverity(conflicts: readonly TagConflict[]): ConflictSeverity | undefined {
    if (conflicts.some(conflict => conflict.severity === 'block')) return 'block'
    if (conflicts.length > 0) return 'warn'
    return undefined
  }
}
