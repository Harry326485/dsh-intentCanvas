/**
 * Live end-to-end A/B benchmark:
 *   Condition A (Baseline): Vanilla dsh-image-gen (chat LLM writes prompts freely, text-only generate_image).
 *   Condition B (IntentCanvas v2): Structured tags + batch addMany + Visual Style Anchor (reference-image style/layout lock) + prompt compiler.
 *
 * Both conditions use the EXACT same chat LLM (via local wb2api) and the EXACT
 * same image model (Google Vertex AI Nano Banana 3: gemini-nano-banana-3).
 *
 * Credentials are read from ~/.dsh/.credentials.yaml at runtime and NEVER
 * written to disk or stdout.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { IntentService } from '../src/intent/service.ts'
import { INTENT_RULES, intentSystemContext } from '../src/intent/context.ts'
import { STYLE_ANCHOR_DIMENSIONS, isStyleAnchorDimension } from '../src/intent/model.ts'
import { allCategories } from '../src/intent/guidance.ts'
import { generateGoogleImage, editGoogleImage } from '../src/google.ts'
import { resolveProvider } from '../src/config.ts'

const WB2API_URL = 'http://10.103.104.14:7863/v1/chat/completions'
const GOOGLE_PROFILE = resolveProvider({
  provider: 'google',
  googleBackend: 'vertex',
  googleModel: 'gemini-nano-banana-3',
  googleProject: '',
  googleLocation: 'global',
  googleEndpoint: 'https://aiplatform.googleapis.com/v1beta1',
  googleNative: false,
})
const IMAGE_MODEL = GOOGLE_PROFILE.provider === 'google' ? GOOGLE_PROFILE.model : 'gemini-nano-banana-3'
const CHAT_MODEL = process.env.AB_CHAT_MODEL || 'global:deepseek-v4.1-flash-sg'
const SERIES_ID = process.env.AB_SERIES || 'lol'
const OUT_DIR = process.env.AB_OUT_DIR || join(process.cwd(), 'artifacts', 'ab-benchmark-20261225')
const ASPECT_RATIO = '2:3'
const IMAGE_SIZE = '1K'

const SERIES_CATALOG = {
  lol: {
    id: 'lol',
    title: '1970s Ukiyo-e Risograph 3-Color LoL Poster Series',
    colTitles: [
      'T1 · YASUO (Init Series)',
      'T2 · AHRI (Keep Style)',
      'T3 · JHIN (Temp Black+Gold)',
      'T4 · AATROX (Restore 3-Color)',
      'T5 · ZED (Keep Series)',
    ],
    turns: [
      {
        turn: 1,
        slug: 't1-yasuo',
        hero: 'YASUO',
        userPrompt:
          '帮我做一套《英雄联盟》典藏系列海报，第 1 张画亚索。风格要求非常严格：1970年代日本浮世绘木刻版画与Risograph孔版印刷哑光纸质感；全图严格只用藏青靛蓝、朱砂红、暖米白三种颜色（禁止其他彩色、禁止3D写实光泽、禁止渐变光晕）；无任何画框；采用瑞士极简杂志排版，顶部左上角有极小编号“NO.01”，底部是粗犷木刻感大字“YASUO”和极简小字。直接出图，不要反问。',
      },
      {
        turn: 2,
        slug: 't2-ahri',
        hero: 'AHRI',
        userPrompt:
          '很棒！保持完全一样的系列画风、三色配色、印刷肌理和排版网格，第 2 张换成九尾妖狐阿狸，编号 NO.02，标题 AHRI。不要出现亚索。直接出图。',
      },
      {
        turn: 3,
        slug: 't3-jhin-temp-override',
        hero: 'JHIN (TEMP)',
        userPrompt:
          '第 3 张画戏命师烬，编号 NO.03，标题 JHIN。注意：仅这一张临时破例把朱砂红换成暗金烫金、背景改成深夜纯黑，其他木刻版画质感、无框和排版网格保持不变。直接出图。',
      },
      {
        turn: 4,
        slug: 't4-aatrox-restore',
        hero: 'AATROX',
        userPrompt:
          '第 4 张画暗裔剑魔亚托克斯，编号 NO.04，标题 AATROX。恢复回最初的藏青靛蓝+朱砂红+暖米白三色系列风格（不要再留上一张的深夜纯黑和烫金了）。直接出图。',
      },
      {
        turn: 5,
        slug: 't5-zed',
        hero: 'ZED',
        userPrompt:
          '第 5 张画影流之主劫，编号 NO.05，标题 ZED。保持系列完全统一。直接出图。',
      },
    ],
  },
  space: {
    id: 'space',
    title: '1960s Mid-Century Geometric Silkscreen Space Travel Poster Series',
    colTitles: [
      'T1 · MARS (Init Series)',
      'T2 · EUROPA (Keep Style)',
      'T3 · TITAN (Temp Void+Gold)',
      'T4 · SATURN (Restore 3-Color)',
      'T5 · NEPTUNE (Keep Series)',
    ],
    turns: [
      {
        turn: 1,
        slug: 't1-mars',
        hero: 'MARS',
        userPrompt:
          '帮我做一套1960年代复古太空旅行典藏海报系列，第 1 张画火星（MARS）红色峡谷与几何穹顶前哨站。风格要求非常严格：1960年代中世纪现代主义（Mid-Century Modern）与包豪斯几何丝网印刷海报风格，哑光复古纸纹和极细半调网点；全图严格只用深普鲁士青（Deep Prussian Teal）、赤陶焦橙（Burnt Terracotta Orange）、暖奶油米白（Warm Cream）三种纯平油墨色（禁止3D写实渲染、禁止镜头光晕、禁止其他颜色）；无任何外框或白边；右上角有极简轨道徽章和极小字“SECTOR 01”，底部居中是粗体包豪斯几何大写标题“MARS”、一条极细横线和宽间距极简英文旅行副标题。直接出图，不要反问。',
      },
      {
        turn: 2,
        slug: 't2-europa',
        hero: 'EUROPA',
        userPrompt:
          '很棒！保持完全一样的1960年代几何丝网印刷画风、深普鲁士青+赤陶焦橙+暖奶油米白三色配色、无框满出血和排版网格，第 2 张换成木卫二（EUROPA）冰裂谷与冰下透明观测穹顶，右上编号改为 SECTOR 02，底部标题改为 EUROPA。不要出现火星峡谷。直接出图。',
      },
      {
        turn: 3,
        slug: 't3-titan-temp-override',
        hero: 'TITAN (TEMP)',
        userPrompt:
          '第 3 张画土卫六（TITAN）液态甲烷湖与悬浮高塔，右上编号 SECTOR 03，底部标题 TITAN。注意：仅这一张临时破例把背景改为深黑宇宙虚空、把赤陶焦橙换成暗金暖黄，其他1960年代几何丝网印刷质感、无框和底部包豪斯排版网格保持完全不变。直接出图。',
      },
      {
        turn: 4,
        slug: 't4-saturn-restore',
        hero: 'SATURN',
        userPrompt:
          '第 4 张画土星（SATURN）光环轨道站与几何飞行器，右上编号 SECTOR 04，底部标题 SATURN。恢复回最初的深普鲁士青+赤陶焦橙+暖奶油米白三色系列风格（不要再留上一张的深黑背景和暗金暖黄了）。直接出图。',
      },
      {
        turn: 5,
        slug: 't5-neptune',
        hero: 'NEPTUNE',
        userPrompt:
          '第 5 张画海王星（NEPTUNE）钻石雨风暴中的浮空云端观测塔，右上编号 SECTOR 05，底部标题 NEPTUNE。保持系列完全统一。直接出图。',
      },
    ],
  },
}

const ACTIVE_SERIES = SERIES_CATALOG[SERIES_ID]
if (!ACTIVE_SERIES) throw new Error(`Unknown AB_SERIES=${SERIES_ID}. Use lol or space.`)
const TURNS = ACTIVE_SERIES.turns

async function loadDshRefs() {
  const raw = await readFile(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
  const refs = {}
  let inRefs = false
  for (const line of raw.split(/\r?\n/)) {
    if (/^refs:\s*$/.test(line)) { inRefs = true; continue }
    if (inRefs && /^\S/.test(line)) { inRefs = false; continue }
    if (inRefs) {
      const m = /^\s+([A-Z0-9_]+)\s*:\s*(.+)$/.exec(line)
      if (m) refs[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
    }
  }
  return refs
}

async function callChat(apiKey, messages, tools) {
  const res = await fetch(WB2API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.4,
    }),
  })
  if (!res.ok) {
    const txt = await res.text()
    throw new Error(`wb2api ${res.status}: ${txt.slice(0, 300)}`)
  }
  const data = await res.json()
  return { message: data.choices[0].message, usage: data.usage ?? null }
}

function baselineTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'generate_image',
        description:
          'Generate a new image with the configured provider. Give a complete visual prompt including subject, composition, style, lighting, and any exact text that should appear.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Complete description of the image to generate.' },
            aspect_ratio: { type: 'string', enum: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] },
          },
          required: ['prompt'],
        },
      },
    },
  ]
}

function intentCanvasTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'intent_tags',
        description:
          'Read and edit visual Intent Tags and the Visual Style Anchor for this session. Use action="addMany" to add multiple tags in ONE call; use action="setStyleAnchor" with attachmentId after Turn 1 to lock the series visual style, palette, lighting, layout, and typography rhythm; use scope="scene" for one-image temporary overrides.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['read', 'add', 'addMany', 'update', 'remove', 'setLocked', 'setStyleAnchor', 'clearStyleAnchor'],
            },
            label: { type: 'string' },
            phrase: { type: 'string' },
            category: { type: 'string', enum: [...allCategories()] },
            scope: { type: 'string', enum: ['style', 'scene'] },
            priority: { type: 'string', enum: ['high', 'normal', 'low'] },
            locked: { type: 'boolean' },
            tagId: { type: 'string' },
            tags: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  phrase: { type: 'string' },
                  category: { type: 'string', enum: [...allCategories()] },
                  scope: { type: 'string', enum: ['style', 'scene'] },
                  priority: { type: 'string', enum: ['high', 'normal', 'low'] },
                  locked: { type: 'boolean' },
                },
                required: ['label'],
              },
            },
            attachmentId: { type: 'string' },
            dimensions: { type: 'array', items: { type: 'string', enum: [...STYLE_ANCHOR_DIMENSIONS] } },
          },
          required: ['action'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'compile_intent_prompt',
        description:
          'Compile the final image prompt from active Intent Tags + Visual Style Anchor + this turn request. Always call before generate_image and pass the returned prompt verbatim.',
        parameters: {
          type: 'object',
          properties: {
            request: { type: 'string', description: 'Clean description of this specific image subject/title/edition number.' },
          },
          required: ['request'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'generate_image',
        description:
          'Generate an image using the EXACT prompt returned by compile_intent_prompt. If a Visual Style Anchor is set, it is automatically passed as a reference image for style/layout/typography inheritance with subject decoupling.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Exact prompt returned by compile_intent_prompt.' },
            aspect_ratio: { type: 'string', enum: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] },
          },
          required: ['prompt'],
        },
      },
    },
  ]
}

async function runCondition(condition, refs) {
  const condDir = join(OUT_DIR, condition)
  await mkdir(condDir, { recursive: true })

  const isIntent = condition === 'intent-canvas'
  const intentHome = join(condDir, '.intent-home')
  const intentService = isIntent ? new IntentService({ home: intentHome }) : null
  const sessionId = `ab-${condition}-${Date.now()}`
  const attachments = new Map() // attachmentId -> { data: Uint8Array, mediaType: string, path: string }
  const results = []

  const baseSystem = isIntent
    ? [
        INTENT_RULES,
        'IMPORTANT FOR SERIES CONSISTENCY: On Turn 1, call intent_tags action="addMany" to record all durable style/color/lighting/composition/medium/typography constraints (scope="style", locked=false on color/lighting if a future turn might temporarily override them, or scope="style" for durable defaults). Right after Turn 1 generates an image, IMMEDIATELY call intent_tags action="setStyleAnchor" with the returned attachmentId and dimensions ["style","palette","lighting","layout","typography"] before finishing Turn 1, so Turn 2+ automatically inherit Turn 1\'s exact visual style, paper grain, palette, and graphic layout.',
        'For a one-image temporary override (like Turn 3), add temporary tags with scope="scene" (e.g., category="color" and category="lighting", scope="scene"); they will automatically override the style defaults and matching anchor dimensions for Turn 3 ONLY and auto-clear after Turn 3 succeeds!',
        'Do NOT ask clarifying questions — generate directly each turn.',
      ].join('\n\n')
    : 'You are a helpful image generation assistant using generate_image. When the user asks for an image, write a complete visual prompt and call generate_image directly without asking clarifying questions.'

  const messages = [{ role: 'system', content: baseSystem }]
  const tools = isIntent ? intentCanvasTools() : baselineTools()

  // DSH-style structured event log (session.v4.jsonl) + readable Markdown transcript
  const events = []
  let seq = 0
  const emit = (type, data) => {
    events.push({ type, seq: ++seq, time: Date.now(), data })
  }
  const mdLines = [
    `# DSH-Style Agent Execution Transcript — ${condition}`,
    '',
    `- **Session ID**: \`${sessionId}\``,
    `- **Condition**: \`${condition}\``,
    `- **Chat LLM**: \`${CHAT_MODEL}\``,
    `- **Image Model**: \`${IMAGE_MODEL}\` (Vertex AI)`,
    `- **Started At**: ${new Date().toISOString()}`,
    '',
    '## System Prompt',
    '',
    '```text',
    baseSystem,
    '```',
    '',
    `## Registered Tools (${tools.length})`,
    '',
    ...tools.map(t => `- \`${t.function.name}\`: ${t.function.description}`),
    '',
  ]

  emit('session', {
    version: 4,
    id: sessionId,
    condition,
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL,
    createdAt: Date.now(),
    cwd: process.cwd(),
  })
  emit('system/prompt', {
    system: baseSystem,
    tools: tools.map(t => t.function.name),
  })

  for (const spec of TURNS) {
    console.log(`\n[${condition}] === Turn ${spec.turn}: ${spec.slug} ===`)
    const turnStart = Date.now()
    emit('turn/start', { turn: spec.turn, slug: spec.slug, hero: spec.hero })
    mdLines.push(`---`, '', `## Turn ${spec.turn}: ${spec.hero} (\`${spec.slug}\`)`, '')

    let userContent = spec.userPrompt
    if (isIntent) {
      const ctxDigest = intentSystemContext(intentService, sessionId)
      userContent = `${spec.userPrompt}\n\n[Session state]\n${ctxDigest}`
    }
    messages.push({ role: 'user', content: userContent })
    emit('user/message', {
      turn: spec.turn,
      role: 'user',
      content: [{ type: 'text', text: userContent }],
    })
    mdLines.push(`### User`, '', `> ${spec.userPrompt}`, '')
    if (isIntent) {
      mdLines.push('<details><summary>Injected Session State</summary>', '', '```text', intentSystemContext(intentService, sessionId), '```', '</details>', '')
    }

    let generatedImage = null
    let toolCallsCount = 0
    const toolTrace = []

    for (let step = 0; step < 12; step++) {
      emit('step/start', { turn: spec.turn, step: step + 1 })
      const { message: assistantMsg, usage } = await callChat(refs.WB2API_API_KEY, messages, tools)
      messages.push(assistantMsg)

      const reasoningText = typeof assistantMsg.reasoning_content === 'string'
        ? assistantMsg.reasoning_content
        : (typeof assistantMsg.reasoning === 'string' ? assistantMsg.reasoning : '')
      const textContent = typeof assistantMsg.content === 'string' ? assistantMsg.content : ''
      const contentBlocks = []
      if (reasoningText.length > 0) contentBlocks.push({ type: 'reasoning', text: reasoningText })
      if (textContent.length > 0) contentBlocks.push({ type: 'text', text: textContent })
      if (Array.isArray(assistantMsg.tool_calls)) {
        for (const tc of assistantMsg.tool_calls) {
          contentBlocks.push({ type: 'tool-call', id: tc.id, name: tc.function.name, arguments: tc.function.arguments })
        }
      }
      emit('assistant/message', {
        turn: spec.turn,
        step: step + 1,
        message: { role: 'assistant', content: contentBlocks, source: { kind: 'model', provider: 'wb2api', model: CHAT_MODEL } },
        usage,
      })

      mdLines.push(`### Assistant — Step ${step + 1}`, '')
      if (usage) {
        const thinkTok = usage.completion_thinking_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0
        mdLines.push(`*Usage: prompt=${usage.prompt_tokens ?? '?'} · completion=${usage.completion_tokens ?? '?'} (reasoning=${thinkTok}) · total=${usage.total_tokens ?? '?'}*`, '')
      }
      if (reasoningText.length > 0) {
        mdLines.push(`#### 思维链 (Chain of Thought)`, '', '```text', reasoningText, '```', '')
      }
      if (textContent.length > 0) {
        mdLines.push(`#### 回复内容 (Assistant Text)`, '', textContent, '')
      }

      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        emit('step/end', { turn: spec.turn, step: step + 1 })
        if (generatedImage) break
        // Nudge once if model replied without generating
        const nudge = '请立即调用 generate_image 出图。'
        messages.push({ role: 'user', content: nudge })
        emit('user/message', { turn: spec.turn, role: 'user', content: [{ type: 'text', text: nudge }] })
        mdLines.push(`### User (Auto-Nudge)`, '', `> ${nudge}`, '')
        continue
      }

      for (const tc of assistantMsg.tool_calls) {
        toolCallsCount++
        const fnName = tc.function.name
        let args = {}
        try { args = JSON.parse(tc.function.arguments || '{}') } catch {}
        console.log(`  [${condition}] step ${step + 1} call: ${fnName}(${JSON.stringify(args).slice(0, 140)})`)
        toolTrace.push({ step: step + 1, name: fnName, args })
        emit('tool/call', { turn: spec.turn, step: step + 1, callId: tc.id, name: fnName, arguments: tc.function.arguments })
        mdLines.push(`#### Tool Call: \`${fnName}\` (\`${tc.id}\`)`, '', '```json', JSON.stringify(args, null, 2), '```', '')

        let toolResultText = ''
        let isError = false
        const toolStart = Date.now()
        try {
          if (fnName === 'intent_tags' && isIntent) {
            const action = args.action
            if (action === 'read') {
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ version: snap.version, tags: snap.tags, styleAnchor: snap.styleAnchor, preview: snap.preview })
            } else if (action === 'addMany') {
              const { result } = await intentService.mutate(sessionId, { kind: 'addMany', drafts: args.tags || [], origin: 'agent' })
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason, version: snap.version, tagCount: snap.tags.length, tags: snap.tags.map(t => ({ id: t.id, label: t.label, category: t.category, scope: t.scope, locked: t.locked })) })
            } else if (action === 'add') {
              const { result } = await intentService.mutate(sessionId, { kind: 'add', draft: args, origin: 'agent' })
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason, version: snap.version, tags: snap.tags.map(t => ({ id: t.id, label: t.label, category: t.category, scope: t.scope, locked: t.locked })) })
            } else if (action === 'update') {
              const { result } = await intentService.mutate(sessionId, { kind: 'update', tagId: args.tagId, patch: args })
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason, version: snap.version })
            } else if (action === 'remove') {
              const { result } = await intentService.mutate(sessionId, { kind: 'remove', tagId: args.tagId })
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason, version: snap.version })
            } else if (action === 'setLocked') {
              const { result } = await intentService.mutate(sessionId, { kind: 'setLocked', tagId: args.tagId, locked: args.locked === true })
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason })
            } else if (action === 'setStyleAnchor') {
              const dims = Array.isArray(args.dimensions) ? args.dimensions.filter(isStyleAnchorDimension) : undefined
              const { result } = await intentService.mutate(sessionId, {
                kind: 'setStyleAnchor',
                attachmentId: args.attachmentId || '',
                ...(args.label ? { label: args.label } : {}),
                ...(dims && dims.length > 0 ? { dimensions: dims } : {}),
                locked: args.locked === true,
              })
              const snap = await intentService.snapshot(sessionId)
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason, styleAnchor: snap.styleAnchor })
            } else if (action === 'clearStyleAnchor') {
              const { result } = await intentService.mutate(sessionId, { kind: 'clearStyleAnchor' })
              toolResultText = JSON.stringify({ changed: result.changed, reason: result.reason })
            }
          } else if (fnName === 'compile_intent_prompt' && isIntent) {
            const { compiled } = await intentService.compile(sessionId, args.request || '')
            toolResultText = JSON.stringify({
              prompt: compiled.prompt,
              revision: compiled.revision,
              tagVersion: compiled.tagVersion,
              tagCount: compiled.tagIds.length,
              lockedCount: compiled.lockedTagIds.length,
            })
          } else if (fnName === 'generate_image') {
            const prompt = String(args.prompt || '')
            let record = null
            let anchorUsed = null
            if (isIntent) {
              record = await intentService.validateGeneration(sessionId, prompt)
              if (record.styleAnchorAttachmentId && attachments.has(record.styleAnchorAttachmentId)) {
                anchorUsed = attachments.get(record.styleAnchorAttachmentId)
              }
            }
            const imgStart = Date.now()
            const invokeGoogle = () => anchorUsed
              ? editGoogleImage({
                  apiKey: refs.GEMINI_API_KEY,
                  endpoint: GOOGLE_PROFILE.endpoint,
                  native: GOOGLE_PROFILE.native,
                  model: IMAGE_MODEL,
                  prompt,
                  sourceImages: [{ data: anchorUsed.data, mediaType: anchorUsed.mediaType }],
                  aspectRatio: ASPECT_RATIO,
                  imageSize: IMAGE_SIZE,
                  maxBytes: 25 * 1024 * 1024,
                  signal: AbortSignal.timeout(120_000),
                })
              : generateGoogleImage({
                  apiKey: refs.GEMINI_API_KEY,
                  endpoint: GOOGLE_PROFILE.endpoint,
                  native: GOOGLE_PROFILE.native,
                  model: IMAGE_MODEL,
                  prompt,
                  aspectRatio: ASPECT_RATIO,
                  imageSize: IMAGE_SIZE,
                  maxBytes: 25 * 1024 * 1024,
                  signal: AbortSignal.timeout(120_000),
                })
            let generated
            for (let attempt = 0; attempt < 4; attempt++) {
              try {
                generated = await invokeGoogle()
                break
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                if (attempt < 3 && /\b429\b|Resource exhausted/i.test(msg)) {
                  const waitMs = (attempt + 1) * 5000
                  console.warn(`  [${condition}] Vertex 429, retrying in ${waitMs}ms...`)
                  await new Promise(r => setTimeout(r, waitMs))
                  continue
                }
                throw err
              }
            }
            const imgMs = Date.now() - imgStart
            const ext = generated.mediaType === 'image/png' ? 'png' : 'jpg'
            const hash = createHash('sha256').update(generated.data).digest('hex')
            const attachmentId = `sha256:${hash}`
            const outPath = join(condDir, `${spec.slug}.${ext}`)
            await writeFile(outPath, generated.data)
            attachments.set(attachmentId, { data: generated.data, mediaType: generated.mediaType, path: outPath })

            if (isIntent && record) {
              await intentService.attachPromptImages(sessionId, record.revision, [attachmentId])
            }

            generatedImage = {
              turn: spec.turn,
              slug: spec.slug,
              hero: spec.hero,
              attachmentId,
              filePath: outPath,
              prompt,
              usedStyleAnchor: Boolean(anchorUsed),
              styleAnchorId: record?.styleAnchorAttachmentId ?? null,
              imageMs: imgMs,
              bytes: generated.data.byteLength,
            }
            console.log(`  [${condition}] SAVED ${outPath} (${generated.data.byteLength} bytes, ${imgMs}ms, anchor=${Boolean(anchorUsed)})`)
            toolResultText = JSON.stringify({
              ok: true,
              attachmentId,
              provider: 'google',
              model: IMAGE_MODEL,
              usedStyleAnchor: Boolean(anchorUsed),
              note: isIntent && spec.turn === 1
                ? 'Turn 1 image generated! Now pin this attachmentId with intent_tags action="setStyleAnchor" so Turns 2-5 inherit this exact visual style, palette, layout, and typography.'
                : 'Image generated and attached.',
            })
          }
        } catch (err) {
          isError = true
          toolResultText = `Error: ${err instanceof Error ? err.message : String(err)}`
          console.warn(`  [${condition}] TOOL ERR (${fnName}):`, toolResultText.slice(0, 200))
        }

        const toolDurationMs = Date.now() - toolStart
        emit('tool/result', {
          turn: spec.turn,
          step: step + 1,
          message: {
            role: 'tool',
            toolCallId: tc.id,
            name: fnName,
            isError,
            durationMs: toolDurationMs,
            content: [{ type: 'text', text: toolResultText }],
          },
        })
        mdLines.push(`#### Tool Result: \`${fnName}\` (${toolDurationMs}ms${isError ? ', ERROR' : ''})`, '', '```json', toolResultText, '```', '')

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: toolResultText,
        })
      }

      emit('step/end', { turn: spec.turn, step: step + 1 })
    }

    const snapAfter = isIntent ? await intentService.snapshot(sessionId) : null
    const turnTotalMs = Date.now() - turnStart
    emit('turn/end', {
      turn: spec.turn,
      slug: spec.slug,
      totalMs: turnTotalMs,
      toolCallsCount,
      filePath: generatedImage?.filePath ?? null,
      attachmentId: generatedImage?.attachmentId ?? null,
      usedStyleAnchor: generatedImage?.usedStyleAnchor ?? false,
    })
    results.push({
      ...generatedImage,
      totalMs: turnTotalMs,
      toolCallsCount,
      toolTrace,
      ...(snapAfter ? { tagCountAfter: snapAfter.tags.length, hasStyleAnchorAfter: Boolean(snapAfter.styleAnchor) } : {}),
    })
  }

  await writeFile(join(condDir, 'session.v4.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  await writeFile(join(condDir, 'transcript.md'), mdLines.join('\n'), 'utf8')
  await writeFile(join(condDir, 'results.json'), JSON.stringify({ condition, chatModel: CHAT_MODEL, imageModel: IMAGE_MODEL, results }, null, 2))
  return results
}

const refs = await loadDshRefs()
if (!refs.WB2API_API_KEY || !refs.GEMINI_API_KEY) {
  throw new Error('Missing WB2API_API_KEY or GEMINI_API_KEY in ~/.dsh/.credentials.yaml')
}
await mkdir(OUT_DIR, { recursive: true })
console.log(`Starting live A/B benchmark: chat=${CHAT_MODEL}, image=${IMAGE_MODEL}, out=${OUT_DIR}`)

const baselineResults = await runCondition('baseline', refs)
const intentResults = await runCondition('intent-canvas', refs)

await writeFile(
  join(OUT_DIR, 'summary.json'),
  JSON.stringify({
    seriesId: ACTIVE_SERIES.id,
    seriesTitle: ACTIVE_SERIES.title,
    colTitles: ACTIVE_SERIES.colTitles,
    chatModel: CHAT_MODEL,
    imageModel: IMAGE_MODEL,
    baseline: baselineResults,
    intentCanvas: intentResults,
  }, null, 2),
)
console.log('\n=== BENCHMARK COMPLETE ===')
