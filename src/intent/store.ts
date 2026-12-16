/**
 * Per-session persistence for IntentCanvas documents.
 *
 * One JSON document per DSH session lives below the DSH home, keyed by a hash
 * of the session id, so two sessions can never read each other's tags. Writes
 * are atomic (write-temp + rename) and every read re-validates the stored JSON:
 * a corrupted or hand-edited file degrades to an empty document instead of
 * breaking the panel.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  TAG_LIMITS,
  emptyDocument,
  isTagCategory,
  isTagPriority,
  isTagScope,
  type IntentDocument,
  type IntentTag,
  type PromptRecord,
  type TagChange,
} from './model.js'

/** Resolve the DSH home the same way the host does, without importing it. */
export function resolveIntentHome(home?: string): string {
  return home?.trim() || process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
}

/** Directory holding every session document for this profile. */
export function intentStoreDir(home?: string): string {
  return join(resolveIntentHome(home), 'intent-canvas', 'sessions')
}

/** Stable, filesystem-safe file name for one session. */
export function documentFileName(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32) + '.json'
}

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024

/** A session-scoped store; cheap to construct, safe to share per process. */
export class IntentStore {
  readonly dir: string

  constructor(home?: string) {
    this.dir = intentStoreDir(home)
  }

  /** Absolute path of one session's document. */
  pathFor(sessionId: string): string {
    return join(this.dir, documentFileName(sessionId))
  }

  /** Load one session document, migrating and repairing what it can. */
  async load(sessionId: string): Promise<IntentDocument> {
    const path = this.pathFor(sessionId)
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (isMissing(error)) return emptyDocument()
      throw error
    }
    if (Buffer.byteLength(raw, 'utf8') > MAX_DOCUMENT_BYTES) return emptyDocument()
    try {
      return validateDocument(JSON.parse(raw))
    } catch {
      // A damaged document must not take the session down; start clean.
      return emptyDocument()
    }
  }

  /** Persist one document atomically. */
  async save(sessionId: string, document: IntentDocument): Promise<void> {
    const path = this.pathFor(sessionId)
    await mkdir(dirname(path), { recursive: true })
    const temporary = path + '.' + randomUUID() + '.tmp'
    const text = JSON.stringify(document)
    await writeFile(temporary, text, 'utf8')
    try {
      await rename(temporary, path)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  }

  /** Read-modify-write one session document under a per-session queue. */
  async update(sessionId: string, mutate: (document: IntentDocument) => IntentDocument): Promise<IntentDocument> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve()
    const next = previous.then(async () => {
      const current = await this.load(sessionId)
      const updated = mutate(current)
      await this.save(sessionId, updated)
      return updated
    })
    // Keep the chain alive after a failure so one bad write cannot wedge the
    // session, but never leave an unhandled rejection behind.
    this.queues.set(sessionId, next.then(() => undefined, () => undefined))
    return next
  }

  private readonly queues = new Map<string, Promise<void>>()
}

/** Append one provenance change, capped so a long session cannot grow forever. */
export function appendChange(document: IntentDocument, change: TagChange): TagChange[] {
  const changes = [...document.changes, change]
  return changes.length > TAG_LIMITS.maxChanges ? changes.slice(changes.length - TAG_LIMITS.maxChanges) : changes
}

/** Append one prompt record, capped the same way. */
export function appendPrompt(document: IntentDocument, record: PromptRecord): PromptRecord[] {
  const prompts = [...document.prompts, record]
  return prompts.length > TAG_LIMITS.maxPromptRecords ? prompts.slice(prompts.length - TAG_LIMITS.maxPromptRecords) : prompts
}

/**
 * Validate an untrusted document (disk or HTTP). Unknown fields are dropped,
 * malformed tags are skipped, and counters are repaired to a consistent state.
 */
export function validateDocument(value: unknown): IntentDocument {
  if (!isRecord(value)) return emptyDocument()
  const tags: IntentTag[] = []
  if (Array.isArray(value.tags)) {
    const seen = new Set<string>()
    for (const raw of value.tags) {
      const tag = validateTag(raw)
      if (tag === undefined || seen.has(tag.id)) continue
      seen.add(tag.id)
      tags.push(tag)
      if (tags.length >= TAG_LIMITS.maxTags) break
    }
  }
  const prompts: PromptRecord[] = []
  if (Array.isArray(value.prompts)) {
    for (const raw of value.prompts) {
      const record = validatePromptRecord(raw)
      if (record !== undefined) prompts.push(record)
    }
  }
  const changes: TagChange[] = []
  if (Array.isArray(value.changes)) {
    for (const raw of value.changes) {
      const change = validateChange(raw)
      if (change !== undefined) changes.push(change)
    }
  }
  const version = nonNegativeInteger(value.version) ?? 0
  const highestRevision = prompts.reduce((max, record) => Math.max(max, record.revision), 0)
  const nextRevision = Math.max(nonNegativeInteger(value.nextRevision) ?? 1, highestRevision + 1, 1)
  return {
    schemaVersion: 1,
    version,
    tags,
    prompts: prompts.slice(-TAG_LIMITS.maxPromptRecords),
    nextRevision,
    changes: changes.slice(-TAG_LIMITS.maxChanges),
  }
}

function validateTag(value: unknown): IntentTag | undefined {
  if (!isRecord(value)) return undefined
  const id = boundedString(value.id, 1, 64)
  const label = boundedString(value.label, 1, TAG_LIMITS.maxLabelChars)
  const phrase = boundedString(value.phrase, 1, TAG_LIMITS.maxPhraseChars)
  if (id === undefined || label === undefined || phrase === undefined) return undefined
  if (!isTagCategory(value.category) || !isTagScope(value.scope) || !isTagPriority(value.priority)) return undefined
  return {
    id,
    label,
    phrase,
    category: value.category,
    scope: value.scope,
    priority: value.priority,
    locked: value.locked === true,
    origin: value.origin === 'user' || value.origin === 'agent' || value.origin === 'preset' ? value.origin : 'user',
    updatedAt: nonNegativeInteger(value.updatedAt) ?? Date.now(),
  }
}

function validatePromptRecord(value: unknown): PromptRecord | undefined {
  if (!isRecord(value)) return undefined
  const revision = nonNegativeInteger(value.revision)
  const prompt = typeof value.prompt === 'string' ? value.prompt : undefined
  if (revision === undefined || prompt === undefined) return undefined
  const tags = Array.isArray(value.tags)
    ? value.tags.map(validateTag).filter((tag): tag is IntentTag => tag !== undefined)
    : []
  return {
    revision,
    prompt,
    tagVersion: nonNegativeInteger(value.tagVersion) ?? 0,
    tagIds: stringArray(value.tagIds),
    lockedTagIds: stringArray(value.lockedTagIds),
    tags,
    request: typeof value.request === 'string' ? value.request : '',
    createdAt: nonNegativeInteger(value.createdAt) ?? Date.now(),
    ...(Array.isArray(value.attachmentIds) ? { attachmentIds: stringArray(value.attachmentIds) } : {}),
    ...(() => {
      const verification = validateVerification(value.verification)
      return verification === undefined ? {} : { verification }
    })(),
  }
}

/** Keep only a well-formed E1 verification record; drop anything else. */
function validateVerification(value: unknown): PromptRecord['verification'] {
  if (!isRecord(value)) return undefined
  const outcome = value.outcome
  if (outcome !== 'delivered' && outcome !== 'delivered-after-regeneration' && outcome !== 'delivered-with-unmet') return undefined
  const checklist = Array.isArray(value.checklist)
    ? value.checklist.filter(isRecord).map(item => ({
      id: typeof item.id === 'string' ? item.id.slice(0, 96) : '',
      kind: (['subject-present', 'subject-absent', 'scene', 'lighting', 'style', 'no-text', 'single-image'] as const)
        .find(kind => kind === item.kind) ?? 'style',
      description: {
        zh: isRecord(item.description) && typeof item.description.zh === 'string' ? item.description.zh.slice(0, 120) : '',
        en: isRecord(item.description) && typeof item.description.en === 'string' ? item.description.en.slice(0, 120) : '',
      },
      locked: item.locked === true,
      oneShot: item.oneShot === true,
    })).filter(item => item.id.length > 0)
    : []
  const rounds = Array.isArray(value.rounds)
    ? value.rounds.slice(0, 2).filter(isRecord).map(round => ({
      image: isRecord(round.image)
        ? {
          ...(typeof round.image.attachmentId === 'string' ? { attachmentId: round.image.attachmentId.slice(0, 96) } : {}),
          ...(typeof round.image.uri === 'string' ? { uri: round.image.uri.slice(0, 512) } : {}),
        }
        : {},
      verdicts: Array.isArray(round.verdicts)
        ? round.verdicts.filter(isRecord).map(verdict => ({
          itemId: typeof verdict.itemId === 'string' ? verdict.itemId.slice(0, 96) : '',
          status: verdict.status === 'pass' || verdict.status === 'fail' ? verdict.status : 'unsure' as const,
          evidence: typeof verdict.evidence === 'string' ? verdict.evidence.slice(0, 280) : '',
        })).filter(verdict => verdict.itemId.length > 0)
        : [],
    }))
    : []
  return {
    checklist,
    rounds,
    regenerations: nonNegativeInteger(value.regenerations) ?? 0,
    unmetItemIds: stringArray(value.unmetItemIds),
    unsureItemIds: stringArray(value.unsureItemIds),
    outcome,
  } as NonNullable<PromptRecord['verification']>
}

function validateChange(value: unknown): TagChange | undefined {
  if (!isRecord(value)) return undefined
  const action = value.action
  if (action !== 'add' && action !== 'update' && action !== 'remove' && action !== 'lock' && action !== 'unlock') return undefined
  const tagId = boundedString(value.tagId, 1, 64)
  if (tagId === undefined) return undefined
  return {
    action,
    tagId,
    label: typeof value.label === 'string' ? value.label.slice(0, TAG_LIMITS.maxLabelChars) : '',
    at: nonNegativeInteger(value.at) ?? Date.now(),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedString(value: unknown, min: number, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length < min || trimmed.length > max) return undefined
  return trimmed
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string').slice(0, 200)
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
}
