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
  type TagConflict,
  type TagDraft,
} from './model.js'
import { IntentStore, appendPrompt } from './store.js'
import { applyMutation, extractTags, type IntentMutation, type MutationResult } from './operations.js'
import { decideClarification, type ClarifyDecision } from './guidance.js'

/** One snapshot the panel renders; JSON-safe over HTTP. */
export interface IntentSnapshot {
  sessionId: string
  version: number
  tags: IntentTag[]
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
      prompts: document.prompts,
      nextRevision: document.nextRevision,
      preview: compilePrompt({
        tags: document.tags,
        request: '',
        tagVersion: document.version,
        revision: document.nextRevision,
      }).prompt,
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
      prompts: document.prompts,
      nextRevision: document.nextRevision,
      preview: compilePrompt({
        tags: document.tags,
        request: '',
        tagVersion: document.version,
        revision: document.nextRevision,
      }).prompt,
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

  /** Record which attachments a prompt revision produced. */
  async attachPromptImages(sessionId: string, revision: number, attachmentIds: readonly string[]): Promise<void> {
    if (attachmentIds.length === 0) return
    const document = await this.store.update(sessionId, current => ({
      ...current,
      prompts: current.prompts.map(record => record.revision === revision
        ? { ...record, attachmentIds: [...new Set([...(record.attachmentIds ?? []), ...attachmentIds])] }
        : record),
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
