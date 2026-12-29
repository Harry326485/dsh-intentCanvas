/**
 * HTTP surface for the IntentCanvas panel.
 *
 * Same-origin only, JSON only, bounded bodies. The panel reads a snapshot and
 * writes mutations; the Host stays the single writer of the document, so the
 * conversation, the panel, and the gallery always converge on the same state.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isStyleAnchorDimension, isTagCategory, isTagPriority, isTagScope, type IntentTag, type TagDraft } from './model.js'
import type { IntentMutation } from './operations.js'
import type { IntentService } from './service.js'

/** Route the panel uses for reads and mutations. */
export const INTENT_ROUTE = '/plugins/intent-canvas/intent'

const MAX_BODY_BYTES = 256 * 1024

/** Serve one panel request. */
export async function serveIntent(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { service: IntentService },
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const action = url.searchParams.get('action') ?? 'snapshot'
  // The panel names its own session; the same-origin check below is the trust
  // boundary, exactly like the gallery routes in the base plugin.
  const rawSession = url.searchParams.get('session')
  if (rawSession === null || rawSession.length === 0 || rawSession.length > 200) {
    return json(res, 400, { error: 'no-session' })
  }
  const sessionId = rawSession
  try {
    if (req.method === 'GET' && action === 'snapshot') {
      return json(res, 200, await deps.service.snapshot(sessionId))
    }
    if (req.method === 'POST' && action === 'mutate') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'origin-rejected' })
      const body = await readJson(req)
      if (body === undefined) return json(res, 400, { error: 'invalid-json' })
      const mutation = parseMutation(body)
      if (mutation === undefined) return json(res, 400, { error: 'invalid-mutation' })
      const force = (mutation.kind === 'setLocked' && !mutation.locked)
        || mutation.kind === 'clearStyleAnchor'
        || (isRecord(body) && body.force === true)
      const { result, document } = await deps.service.mutate(sessionId, mutation, { force })
      return json(res, 200, {
        changed: result.changed,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
        ...(result.tagId === undefined ? {} : { tagId: result.tagId }),
        version: document.version,
        tags: document.tags,
        ...(document.styleAnchor === undefined ? {} : { styleAnchor: document.styleAnchor }),
      })
    }
    return json(res, 405, { error: 'method-not-allowed' })
  } catch (error) {
    return json(res, 500, { error: 'internal', message: error instanceof Error ? error.message : String(error) })
  }
}

/** Validate one untrusted mutation body. */
export function parseMutation(value: unknown): IntentMutation | undefined {
  if (!isRecord(value)) return undefined
  switch (value.kind) {
    case 'add': {
      const draft = parseDraft(value.draft)
      if (draft === undefined || draft.label === undefined) return undefined
      return { kind: 'add', draft: draft as TagDraft, origin: 'user' }
    }
    case 'update': {
      const tagId = typeof value.tagId === 'string' ? value.tagId : undefined
      const patch = parseDraft(value.patch, true)
      if (tagId === undefined || patch === undefined) return undefined
      return { kind: 'update', tagId, patch }
    }
    case 'remove': {
      return typeof value.tagId === 'string' ? { kind: 'remove', tagId: value.tagId } : undefined
    }
    case 'setLocked': {
      return typeof value.tagId === 'string' && typeof value.locked === 'boolean'
        ? { kind: 'setLocked', tagId: value.tagId, locked: value.locked }
        : undefined
    }
    case 'replaceAll': {
      if (!Array.isArray(value.tags)) return undefined
      const tags: IntentTag[] = []
      for (const raw of value.tags) {
        const tag = parseTag(raw)
        if (tag === undefined) return undefined
        tags.push(tag)
      }
      return { kind: 'replaceAll', tags }
    }
    case 'setStyleAnchor': {
      if (typeof value.attachmentId !== 'string' || value.attachmentId.trim().length === 0) return undefined
      const dimensions = Array.isArray(value.dimensions)
        ? value.dimensions.filter(isStyleAnchorDimension)
        : undefined
      return {
        kind: 'setStyleAnchor',
        attachmentId: value.attachmentId,
        ...(typeof value.label === 'string' ? { label: value.label } : {}),
        ...(dimensions !== undefined && dimensions.length > 0 ? { dimensions } : {}),
        ...(typeof value.locked === 'boolean' ? { locked: value.locked } : {}),
        ...(typeof value.revision === 'number' ? { revision: value.revision } : {}),
      }
    }
    case 'clearStyleAnchor': return { kind: 'clearStyleAnchor' }
    default: return undefined
  }
}

function parseDraft(value: unknown, partial = false): Partial<TagDraft> | undefined {
  if (!isRecord(value)) return undefined
  const draft: Partial<TagDraft> = {}
  if (value.label !== undefined) {
    if (typeof value.label !== 'string') return undefined
    draft.label = value.label
  } else if (!partial) return undefined
  if (value.phrase !== undefined) {
    if (typeof value.phrase !== 'string') return undefined
    draft.phrase = value.phrase
  }
  if (value.category !== undefined) {
    if (!isTagCategory(value.category)) return undefined
    draft.category = value.category
  }
  if (value.scope !== undefined) {
    if (!isTagScope(value.scope)) return undefined
    draft.scope = value.scope
  }
  if (value.priority !== undefined) {
    if (!isTagPriority(value.priority)) return undefined
    draft.priority = value.priority
  }
  if (value.locked !== undefined) {
    if (typeof value.locked !== 'boolean') return undefined
    draft.locked = value.locked
  }
  return draft
}

function parseTag(value: unknown): IntentTag | undefined {
  const draft = parseDraft(value)
  if (draft === undefined || !isRecord(value)) return undefined
  if (typeof value.id !== 'string' || value.id.length === 0) return undefined
  if (draft.label === undefined) return undefined
  return {
    id: value.id.slice(0, 64),
    label: draft.label,
    phrase: draft.phrase ?? draft.label,
    category: draft.category ?? 'detail',
    scope: draft.scope ?? 'style',
    priority: draft.priority ?? 'normal',
    locked: draft.locked === true,
    origin: value.origin === 'agent' || value.origin === 'preset' ? value.origin : 'user',
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  const host = req.headers.host
  if (origin === undefined || host === undefined) return true
  return origin === `http://${host}` || origin === `https://${host}`
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.byteLength
    if (bytes > MAX_BODY_BYTES) throw new Error('request-too-large')
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
