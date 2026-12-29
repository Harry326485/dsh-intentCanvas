/**
 * Agent tools for IntentCanvas.
 *
 * The model never free-hands the prompt. It reads the tag state, proposes tag
 * changes, asks a clarification only when the guidance engine says the picture
 * is still ambiguous, and then generates from the *compiled* prompt. The tools
 * are the only write path the model has, and the compiled prompt is returned to
 * the model so it can see exactly what the image will be drawn from.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { IntentService } from './service.js'
import { allCategories } from './guidance.js'
import { STYLE_ANCHOR_DIMENSIONS, isStyleAnchorDimension, type StyleAnchorDimension, type TagDraft } from './model.js'

/** Resolve the session id a tool call belongs to. */
export function sessionIdOf(exec: { agent?: { id?: string } }): string | undefined {
  const id = exec.agent?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Options for one generation callback, kept narrow so tools stay testable. */
export interface IntentGenerateRequest {
  prompt: string
  sessionId: string
  revision: number
}

/** Callback the host supplies so this module does not depend on the image core. */
export type IntentGenerate = (request: IntentGenerateRequest) => Promise<{ attachmentIds: string[]; summary: string }>

/**
 * Register every IntentCanvas tool on the calling context.
 * `generate` is injected by the host entry so the tools stay independent of the
 * provider plumbing and can be unit-tested with a stub.
 */
export function registerIntentTools(
  ctx: Context,
  service: IntentService,
  options: { generate?: IntentGenerate; locale?: () => string } = {},
): void {
  const requireSession = (exec: { agent?: { id?: string } }): string => {
    const sessionId = sessionIdOf(exec)
    if (sessionId === undefined) throw new Error('IntentCanvas needs a session; this call has none.')
    return sessionId
  }

  ctx.tools.register(defineTool({
    name: 'intent_tags',
    description: [
      'Read and edit the visual Intent Tags and Visual Style Anchor of this session. Tags are the structured constraints every generated prompt is compiled from.',
      'Call action="read" first to see the current tags, active style anchor, and compiled prompt preview.',
      'Use action="addMany" with the tags array to add multiple visual decisions in ONE tool call when establishing an initial visual identity (prefer addMany over calling add repeatedly).',
      'Use action="add" for a single new visual decision (style, color, lighting, composition, subject, scene, mood, medium, detail).',
      'Use action="update" to refine a tag, action="remove" to drop one, action="setLocked" to freeze a constraint; only the user can release it in the panel.',
      'Use action="setStyleAnchor" with attachmentId (and optional label, dimensions, locked) after the first approved image of a series so subsequent generate_image calls automatically inherit that image\'s exact rendering medium, palette, lighting, layout, and typography rhythm while replacing the subject. Use action="clearStyleAnchor" to release an unlocked anchor.',
      'Locked tags and locked style anchors are hard constraints: update, remove, and unlock are refused on them unless the user explicitly unlocks first. Never work around a locked constraint.',
      'Set scope="style" for durable series identity and scope="scene" for this picture only. Unlocked scene tags clear after success, remain on failure, and override unlocked style tags in the same category. Locked scene tags persist. Re-add scene tags for another picture if needed.',
      'Calling add with an existing label is refused; read first instead of guessing.',
    ].join(' '),
    parameters: {
      action: { type: 'string', required: true, enum: ['read', 'add', 'addMany', 'update', 'remove', 'setLocked', 'setStyleAnchor', 'clearStyleAnchor'], description: 'The operation to perform.' },
      label: { type: 'string', description: 'Short user-facing tag label (required for add) or optional label for setStyleAnchor.' },
      phrase: { type: 'string', description: 'English phrase that enters the compiled prompt. Defaults to the label.' },
      category: { type: 'string', enum: [...allCategories()], description: 'Semantic category. Defaults to detail.' },
      scope: { type: 'string', enum: ['style', 'scene'], description: 'style = durable constraint, scene = this picture only, cleared after successful generation unless locked. Defaults to style.' },
      priority: { type: 'string', enum: ['high', 'normal', 'low'], description: 'Prompt ordering weight. Defaults to normal.' },
      locked: { type: 'boolean', description: 'For setLocked: the new lock state. For add / setStyleAnchor: create already locked.' },
      tagId: { type: 'string', description: 'Exact tag id, required for update, remove, and setLocked.' },
      tags: {
        type: 'array',
        description: 'For action="addMany": list of tag drafts to add in a single call.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', required: true },
            phrase: { type: 'string' },
            category: { type: 'string', enum: [...allCategories()] },
            scope: { type: 'string', enum: ['style', 'scene'] },
            priority: { type: 'string', enum: ['high', 'normal', 'low'] },
            locked: { type: 'boolean' },
          },
        },
      },
      attachmentId: { type: 'string', description: 'For action="setStyleAnchor": attachment id (e.g. sha256:...) of the reference image anchoring this series.' },
      dimensions: {
        type: 'array',
        items: { type: 'string', enum: [...STYLE_ANCHOR_DIMENSIONS] },
        description: 'For action="setStyleAnchor": visual dimensions to inherit (defaults to style, palette, lighting, layout, typography; never includes subject).',
      },
      revision: { type: 'integer', description: 'For action="setStyleAnchor": optional prompt revision that produced the anchor image.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          changed: { type: 'boolean', required: true },
          reason: { type: 'string' },
          version: { type: 'integer', required: true },
          tags: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            id: { type: 'string', required: true },
            label: { type: 'string', required: true },
            phrase: { type: 'string', required: true },
            category: { type: 'string', required: true },
            scope: { type: 'string', required: true },
            priority: { type: 'string', required: true },
            locked: { type: 'boolean', required: true },
          } } },
          styleAnchor: {
            type: 'object',
            additionalProperties: false,
            properties: {
              attachmentId: { type: 'string', required: true },
              label: { type: 'string' },
              dimensions: { type: 'array', required: true, items: { type: 'string' } },
              locked: { type: 'boolean', required: true },
              revision: { type: 'integer' },
            },
          },
          compiledPrompt: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      const action = String(args.action ?? '')
      const formatResponse = (snapshot: Awaited<ReturnType<IntentService['snapshot']>>, changed: boolean, reason?: string) => ({
        changed,
        ...(reason === undefined ? {} : { reason }),
        version: snapshot.version,
        tags: snapshot.tags.map(tag => ({
          id: tag.id, label: tag.label, phrase: tag.phrase, category: tag.category,
          scope: tag.scope, priority: tag.priority, locked: tag.locked,
        })),
        ...(snapshot.styleAnchor === undefined ? {} : {
          styleAnchor: {
            attachmentId: snapshot.styleAnchor.attachmentId,
            ...(snapshot.styleAnchor.label === undefined ? {} : { label: snapshot.styleAnchor.label }),
            dimensions: snapshot.styleAnchor.dimensions,
            locked: snapshot.styleAnchor.locked,
            ...(snapshot.styleAnchor.revision === undefined ? {} : { revision: snapshot.styleAnchor.revision }),
          },
        }),
        compiledPrompt: snapshot.preview,
      })
      if (action === 'read') {
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, false)
      }
      if (action === 'addMany') {
        const rawList = Array.isArray(args.tags) ? args.tags : []
        const drafts: TagDraft[] = rawList
          .filter(item => typeof item === 'object' && item !== null)
          .map(raw => {
            const item = raw as Record<string, unknown>
            const draft: TagDraft = { label: typeof item.label === 'string' ? item.label : '' }
            if (typeof item.phrase === 'string') draft.phrase = item.phrase
            if (typeof item.category === 'string') draft.category = item.category as NonNullable<TagDraft['category']>
            if (typeof item.scope === 'string') draft.scope = item.scope as NonNullable<TagDraft['scope']>
            if (typeof item.priority === 'string') draft.priority = item.priority as NonNullable<TagDraft['priority']>
            if (typeof item.locked === 'boolean') draft.locked = item.locked
            return draft
          })
        const { result } = await service.mutate(sessionId, { kind: 'addMany', drafts, origin: 'agent' })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'add') {
        const label = typeof args.label === 'string' ? args.label : ''
        const draft: TagDraft = { label }
        if (typeof args.phrase === 'string') draft.phrase = args.phrase
        if (typeof args.category === 'string') draft.category = args.category as NonNullable<TagDraft['category']>
        if (typeof args.scope === 'string') draft.scope = args.scope as NonNullable<TagDraft['scope']>
        if (typeof args.priority === 'string') draft.priority = args.priority as NonNullable<TagDraft['priority']>
        if (typeof args.locked === 'boolean') draft.locked = args.locked
        const { result } = await service.mutate(sessionId, { kind: 'add', draft, origin: 'agent' })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'update') {
        const tagId = typeof args.tagId === 'string' ? args.tagId : ''
        const patch: Partial<TagDraft> = {}
        if (typeof args.label === 'string') patch.label = args.label
        if (typeof args.phrase === 'string') patch.phrase = args.phrase
        if (typeof args.category === 'string') patch.category = args.category as NonNullable<TagDraft['category']>
        if (typeof args.scope === 'string') patch.scope = args.scope as NonNullable<TagDraft['scope']>
        if (typeof args.priority === 'string') patch.priority = args.priority as NonNullable<TagDraft['priority']>
        const { result } = await service.mutate(sessionId, { kind: 'update', tagId, patch })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'remove') {
        const tagId = typeof args.tagId === 'string' ? args.tagId : ''
        const { result } = await service.mutate(sessionId, { kind: 'remove', tagId })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'setLocked') {
        const tagId = typeof args.tagId === 'string' ? args.tagId : ''
        const locked = args.locked === true
        const { result } = await service.mutate(sessionId, { kind: 'setLocked', tagId, locked })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'setStyleAnchor') {
        const attachmentId = typeof args.attachmentId === 'string' ? args.attachmentId : ''
        const dimensions: StyleAnchorDimension[] | undefined = Array.isArray(args.dimensions)
          ? args.dimensions.filter(isStyleAnchorDimension)
          : undefined
        const { result } = await service.mutate(sessionId, {
          kind: 'setStyleAnchor',
          attachmentId,
          ...(typeof args.label === 'string' ? { label: args.label } : {}),
          ...(dimensions !== undefined && dimensions.length > 0 ? { dimensions } : {}),
          ...(typeof args.locked === 'boolean' ? { locked: args.locked } : {}),
          ...(typeof args.revision === 'number' ? { revision: args.revision } : {}),
        })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      if (action === 'clearStyleAnchor') {
        const { result } = await service.mutate(sessionId, { kind: 'clearStyleAnchor' })
        const snapshot = await service.snapshot(sessionId)
        return formatResponse(snapshot, result.changed, result.reason)
      }
      throw new Error(`Unknown action ${JSON.stringify(action)}. Use read, add, addMany, update, remove, setLocked, setStyleAnchor, or clearStyleAnchor.`)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'clarify_intent',
    description: [
      'Check whether this turn needs one short clarification before drawing, and get clickable options to offer.',
      'Call it when the user request is vague about style, palette, lighting, or framing. It returns shouldAsk plus question cards; put those options to the user with ask_user_question instead of inventing your own.',
      'When shouldAsk is false, generate immediately without asking. Do not ask twice about a category that already has a tag, and never ask about a locked tag.',
    ].join(' '),
    parameters: {
      request: { type: 'string', required: true, description: 'The user request verbatim.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          shouldAsk: { type: 'boolean', required: true },
          reason: { type: 'string', required: true },
          questions: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            id: { type: 'string', required: true },
            question: { type: 'string', required: true },
            options: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
              label: { type: 'string', required: true },
              phrase: { type: 'string', required: true },
            } } },
          } } },
          conflicts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            tagLabel: { type: 'string', required: true },
            severity: { type: 'string', required: true },
            message: { type: 'string', required: true },
          } } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      const request = typeof args.request === 'string' ? args.request : ''
      const decision = await service.clarify(sessionId, request, options.locale?.())
      const conflicts = await service.conflicts(sessionId, request)
      return {
        shouldAsk: decision.shouldAsk || conflicts.some(conflict => conflict.severity === 'block'),
        reason: decision.reason,
        questions: decision.questions.map(question => ({
          id: question.id,
          question: question.question,
          options: question.options.map(option => ({ label: option.label, phrase: option.tag.phrase ?? option.label })),
        })),
        conflicts: conflicts.map(conflict => ({ tagLabel: conflict.tagLabel, severity: conflict.severity, message: conflict.message })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'compile_intent_prompt',
    description: [
      'Compile the final image prompt from every active Intent Tag plus this turn\'s request, and record a new prompt revision.',
      'Always call this before generating: it guarantees locked tags and durable style tags reach the model, which free-form prompt writing silently drops.',
      'Pass the returned prompt to generate_image unchanged. The revision it returns must be echoed to record_intent_result after generation.',
    ].join(' '),
    parameters: {
      request: { type: 'string', required: true, description: 'What the user wants in this picture, in their own words.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          prompt: { type: 'string', required: true },
          revision: { type: 'integer', required: true },
          tagVersion: { type: 'integer', required: true },
          tagCount: { type: 'integer', required: true },
          lockedCount: { type: 'integer', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      const request = typeof args.request === 'string' ? args.request : ''
      const { compiled } = await service.compile(sessionId, request)
      return {
        prompt: compiled.prompt,
        revision: compiled.revision,
        tagVersion: compiled.tagVersion,
        tagCount: compiled.tagIds.length,
        lockedCount: compiled.lockedTagIds.length,
        warnings: compiled.warnings,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'record_intent_result',
    description: [
      'Link generated images to the prompt revision that produced them, so the gallery can show which tags shaped each picture.',
      'Call it right after a successful generate_image or generate_images with that call\'s revision and the returned attachment ids.',
    ].join(' '),
    parameters: {
      revision: { type: 'integer', required: true, description: 'The revision returned by compile_intent_prompt.' },
      attachmentIds: { type: 'array', items: { type: 'string' }, required: true, description: 'Attachment ids of the produced images.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          recorded: { type: 'boolean', required: true },
          revision: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const sessionId = requireSession(exec)
      const revision = typeof args.revision === 'number' ? args.revision : 0
      const attachmentIds = Array.isArray(args.attachmentIds)
        ? args.attachmentIds.filter((id): id is string => typeof id === 'string')
        : []
      await service.attachPromptImages(sessionId, revision, attachmentIds)
      return { recorded: attachmentIds.length > 0, revision }
    },
  }))
}
