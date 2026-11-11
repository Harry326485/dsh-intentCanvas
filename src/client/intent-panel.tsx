/**
 * IntentCanvas tag panel.
 *
 * Renders in the ambient dock below the composer: a compact summary line that
 * expands into the grouped, editable tag board. The panel is a *view* of the
 * Host document — it never holds the authoritative state, so the conversation
 * and the gallery always agree with it.
 *
 * Design rules that matter for the product:
 * - collapsed by default; one glance shows the style identity and lock count;
 * - tags are grouped by category with locked ones first, matching the prompt
 *   compiler's ordering so what users see is what the model receives;
 * - every edit is one click away (lock, edit, delete), never a settings page;
 * - a conflict or a locked-tag refusal is shown inline, not as a modal.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  TAG_CATEGORY_LABELS,
  TAG_SCOPES,
  groupTags,
  type IntentTag,
  type TagCategory,
  type TagDraft,
} from '../intent/model.js'
import { INTENT_ROUTE } from '../intent/route.js'
import type { IntentSnapshot } from '../intent/service.js'

/** Locale service shape the host injects (kept structural to avoid a hard import). */
export interface PanelLocale {
  getSnapshot?(): { active?: string } | undefined
  subscribe?(listener: () => void): () => void
}

/** Props the dock slot supplies plus the locale this plugin injects. */
export interface IntentPanelProps {
  sessionId?: string | undefined
  locale?: PanelLocale | undefined
}

const EMPTY: IntentSnapshot = {
  sessionId: '', version: 0, tags: [], prompts: [], nextRevision: 1, preview: '',
}

/** Text table for the two supported locales. */
const TEXT = {
  zh: {
    panelTitle: '意图标签',
    panelSubtitle: '长期风格持续沿用；仅本张标签成功生成后清除，锁定项保留',
    empty: '还没有标签。描述你想要的画面，Agent 会自动建立标签。',
    add: '添加标签',
    addLabel: '标签名',
    addPhrase: '英文提示词短语（可留空）',
    save: '保存',
    cancel: '取消',
    lock: '锁定',
    unlock: '解锁',
    edit: '编辑',
    remove: '删除',
    locked: '已锁定',
    style: '长期风格',
    scene: '仅本张（锁定则保留）',
    prompt: '标签编译预览',
    showPrompt: '查看标签编译预览',
    hidePrompt: '收起 Prompt',
    loading: '正在加载标签…',
    error: '标签服务暂不可用',
    duplicate: '已有相同标签',
    versions: 'Prompt 版本',
    lockedHint: '锁定防止 AI 修改标签，只有你能解锁；图片仍可能不符合要求',
    scopeStyle: '长期风格',
    scopeScene: '仅本张（成功后清除）',
    priorityHigh: '高',
    priorityNormal: '普通',
    priorityLow: '低',
    category: '类别',
    scope: '作用范围',
    priority: '优先级',
  },
  en: {
    panelTitle: 'Intent tags',
    panelSubtitle: 'Style persists; one-image tags clear after success unless locked',
    empty: 'No tags yet. Describe the picture you want and the agent will create them.',
    add: 'Add tag',
    addLabel: 'Label',
    addPhrase: 'Prompt phrase in English (optional)',
    save: 'Save',
    cancel: 'Cancel',
    lock: 'Lock',
    unlock: 'Unlock',
    edit: 'Edit',
    remove: 'Delete',
    locked: 'Locked',
    style: 'Durable style',
    scene: 'One image (persists if locked)',
    prompt: 'Tag compilation preview',
    showPrompt: 'Show tag compilation preview',
    hidePrompt: 'Hide prompt',
    loading: 'Loading tags…',
    error: 'Tag service unavailable',
    duplicate: 'That tag already exists',
    versions: 'Prompt revisions',
    lockedHint: 'Only you can unlock tags; image compliance is not guaranteed',
    scopeStyle: 'Durable style',
    scopeScene: 'One image (clears after success)',
    priorityHigh: 'High',
    priorityNormal: 'Normal',
    priorityLow: 'Low',
    category: 'Category',
    scope: 'Scope',
    priority: 'Priority',
  },
} as const

type Lang = 'zh' | 'en'

/** Read the active language from the locale service. */
function useLang(locale: PanelLocale | undefined): Lang {
  const [lang, setLang] = useState<Lang>(() => (locale?.getSnapshot?.()?.active?.startsWith('en') ? 'en' : 'zh'))
  useEffect(() => {
    if (locale?.subscribe === undefined) return
    return locale.subscribe(() => {
      setLang(locale.getSnapshot?.()?.active?.startsWith('en') ? 'en' : 'zh')
    })
  }, [locale])
  return lang
}

/** Fetch the current snapshot for a session. */
async function fetchSnapshot(sessionId: string, signal: AbortSignal): Promise<IntentSnapshot | undefined> {
  const response = await fetch(`${INTENT_ROUTE}?action=snapshot&session=${encodeURIComponent(sessionId)}`, { signal })
  if (!response.ok) return undefined
  return await response.json() as IntentSnapshot
}

/** Send one mutation to the host. */
async function sendMutation(
  sessionId: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; reason?: string }> {
  const response = await fetch(`${INTENT_ROUTE}?action=mutate&session=${encodeURIComponent(sessionId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) return { ok: false, reason: 'network' }
  const value = await response.json() as { changed?: boolean; reason?: string }
  return value.changed === true ? { ok: true } : { ok: false, ...(value.reason === undefined ? {} : { reason: value.reason }) }
}

/** The tag board. */
export function IntentTagPanel(props: IntentPanelProps) {
  const lang = useLang(props.locale)
  const text = TEXT[lang]
  const sessionId = props.sessionId
  const [snapshot, setSnapshot] = useState<IntentSnapshot>(EMPTY)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [expanded, setExpanded] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [editing, setEditing] = useState<string | undefined>(undefined)
  const [draft, setDraft] = useState<TagDraft>({ label: '' })
  const [adding, setAdding] = useState(false)
  const [message, setMessage] = useState('')
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (sessionId === undefined || sessionId.length === 0) return
    const controller = new AbortController()
    const composed = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    try {
      const next = await fetchSnapshot(sessionId, composed)
      if (!mounted.current) return
      if (next === undefined) {
        setState('error')
        return
      }
      setSnapshot(next)
      setState('ready')
    } catch {
      if (!mounted.current) return
      setState(previous => previous === 'ready' ? previous : 'error')
    }
    return () => { controller.abort() }
  }, [sessionId])

  // Poll while the panel is open: the agent writes the same document through
  // its tools, and the panel must follow those edits without a page refresh.
  useEffect(() => {
    if (sessionId === undefined) return
    void refresh()
    const timer = setInterval(() => { void refresh() }, expanded ? 2500 : 8000)
    return () => { clearInterval(timer) }
  }, [sessionId, expanded, refresh])

  const groups = useMemo(() => groupTags(snapshot.tags), [snapshot.tags])
  const lockedCount = snapshot.tags.filter(tag => tag.locked).length
  const styleCount = snapshot.tags.filter(tag => tag.scope === 'style').length

  const apply = async (body: Record<string, unknown>) => {
    if (sessionId === undefined) return
    const result = await sendMutation(sessionId, body)
    if (!result.ok && result.reason !== undefined) setMessage(result.reason)
    else setMessage('')
    await refresh()
  }

  const beginEdit = (tag: IntentTag) => {
    setEditing(tag.id)
    setAdding(false)
    setDraft({ label: tag.label, phrase: tag.phrase, category: tag.category, scope: tag.scope, priority: tag.priority })
  }

  const submitDraft = async () => {
    const label = (draft.label ?? '').trim()
    if (label.length === 0) return
    if (editing !== undefined) {
      await apply({ kind: 'update', tagId: editing, patch: draft })
      setEditing(undefined)
    } else {
      await apply({ kind: 'add', draft })
      setAdding(false)
    }
    setDraft({ label: '' })
  }

  if (sessionId === undefined || sessionId.length === 0) return null

  return (
    <div className="ic-panel">
      <button
        type="button"
        className="ic-summary"
        aria-expanded={expanded}
        onClick={() => { setExpanded(value => !value) }}
      >
        <span className="ic-summary-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M2.5 4.5h11M2.5 8h7M2.5 11.5h9" />
          </svg>
        </span>
        <span className="ic-summary-title">{text.panelTitle}</span>
        <span className="ic-summary-counts">
          {state === 'loading' ? text.loading : state === 'error' ? text.error : `${snapshot.tags.length} · ${text.style} ${styleCount} · 🔒 ${lockedCount}`}
        </span>
        <span className={`ic-chevron${expanded ? ' ic-chevron-open' : ''}`} aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M4 6l4 4 4-4" /></svg>
        </span>
      </button>

      {expanded ? (
        <div className="ic-board">
          <p className="ic-subtitle">{text.panelSubtitle}</p>
          {state === 'ready' && snapshot.tags.length === 0 ? <p className="ic-empty">{text.empty}</p> : null}
          {groups.map(group => (
            <section key={group.category} className="ic-group">
              <h4 className="ic-group-title">{TAG_CATEGORY_LABELS[group.category][lang]}</h4>
              <div className="ic-chips">
                {group.tags.map(tag => (
                  <TagChip
                    key={tag.id}
                    tag={tag}
                    lang={lang}
                    text={text}
                    editing={editing === tag.id}
                    draft={draft}
                    onDraft={setDraft}
                    onBeginEdit={() => { beginEdit(tag) }}
                    onCancel={() => { setEditing(undefined); setDraft({ label: '' }) }}
                    onSubmit={() => { void submitDraft() }}
                    onToggleLock={() => { void apply({ kind: 'setLocked', tagId: tag.id, locked: !tag.locked }) }}
                    onRemove={() => { void apply({ kind: 'remove', tagId: tag.id }) }}
                  />
                ))}
              </div>
            </section>
          ))}

          {adding || editing !== undefined ? null : (
            <button type="button" className="ic-add" onClick={() => { setAdding(true); setDraft({ label: '' }) }}>
              <span aria-hidden="true">＋</span> {text.add}
            </button>
          )}

          {adding ? (
            <div className="ic-form">
              <input
                className="ic-input"
                autoFocus
                placeholder={text.addLabel}
                value={draft.label}
                onChange={event => setDraft(current => ({ ...current, label: event.target.value }))}
                onKeyDown={event => { if (event.key === 'Enter') void submitDraft(); if (event.key === 'Escape') setAdding(false) }}
              />
              <input
                className="ic-input"
                placeholder={text.addPhrase}
                value={draft.phrase ?? ''}
                onChange={event => setDraft(current => ({ ...current, phrase: event.target.value }))}
                onKeyDown={event => { if (event.key === 'Enter') void submitDraft(); if (event.key === 'Escape') setAdding(false) }}
              />
              <div className="ic-form-row">
                <select
                  className="ic-select"
                  aria-label={text.category}
                  value={draft.category ?? 'detail'}
                  onChange={event => setDraft(current => ({ ...current, category: event.target.value as TagCategory }))}
                >
                  {Object.entries(TAG_CATEGORY_LABELS).map(([value, labels]) => (
                    <option key={value} value={value}>{labels[lang]}</option>
                  ))}
                </select>
                <select
                  className="ic-select"
                  aria-label={text.scope}
                  value={draft.scope ?? 'style'}
                  onChange={event => setDraft(current => ({ ...current, scope: event.target.value as 'style' | 'scene' }))}
                >
                  {TAG_SCOPES.map(scope => (
                    <option key={scope} value={scope}>{scope === 'style' ? text.scopeStyle : text.scopeScene}</option>
                  ))}
                </select>
                <select
                  className="ic-select"
                  aria-label={text.priority}
                  value={draft.priority ?? 'normal'}
                  onChange={event => setDraft(current => ({ ...current, priority: event.target.value as 'high' | 'normal' | 'low' }))}
                >
                  <option value="high">{text.priorityHigh}</option>
                  <option value="normal">{text.priorityNormal}</option>
                  <option value="low">{text.priorityLow}</option>
                </select>
                <button type="button" className="ic-save" onClick={() => { void submitDraft() }}>{text.save}</button>
                <button type="button" className="ic-cancel" onClick={() => { setAdding(false); setDraft({ label: '' }) }}>{text.cancel}</button>
              </div>
            </div>
          ) : null}

          {message.length > 0 ? <p className="ic-message" role="status">{message}</p> : null}

          <div className="ic-footer">
            <button type="button" className="ic-prompt-toggle" onClick={() => { setShowPrompt(value => !value) }}>
              {showPrompt ? text.hidePrompt : text.showPrompt}
            </button>
            <span className="ic-footer-meta">{text.versions}: {snapshot.prompts.length}</span>
          </div>
          {showPrompt ? <pre className="ic-prompt">{snapshot.preview}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

interface ChipProps {
  tag: IntentTag
  lang: Lang
  text: typeof TEXT.zh | typeof TEXT.en
  editing: boolean
  draft: TagDraft
  onDraft: (next: TagDraft) => void
  onBeginEdit: () => void
  onCancel: () => void
  onSubmit: () => void
  onToggleLock: () => void
  onRemove: () => void
}

/** One tag chip with its inline editor. */
function TagChip(props: ChipProps) {
  const { tag, text } = props
  if (props.editing) {
    return (
      <div className="ic-chip ic-chip-editing">
        <input
          className="ic-input ic-input-inline"
          autoFocus
          value={props.draft.label}
          onChange={event => props.onDraft({ ...props.draft, label: event.target.value })}
          onKeyDown={event => { if (event.key === 'Enter') props.onSubmit(); if (event.key === 'Escape') props.onCancel() }}
        />
        <input
          className="ic-input ic-input-inline"
          value={props.draft.phrase ?? ''}
          placeholder={text.addPhrase}
          onChange={event => props.onDraft({ ...props.draft, phrase: event.target.value })}
          onKeyDown={event => { if (event.key === 'Enter') props.onSubmit(); if (event.key === 'Escape') props.onCancel() }}
        />
        <span className="ic-chip-actions">
          <button type="button" className="ic-mini" onClick={props.onSubmit}>{text.save}</button>
          <button type="button" className="ic-mini" onClick={props.onCancel}>{text.cancel}</button>
        </span>
      </div>
    )
  }
  return (
    <div className={`ic-chip${tag.locked ? ' ic-chip-locked' : ''}`}>
      <span className="ic-chip-label">{tag.label}</span>
      <span className={`ic-chip-scope ic-scope-${tag.scope}`}>{tag.scope === 'style' ? text.style : text.scene}</span>
      {tag.priority !== 'normal' ? <span className="ic-chip-priority">{tag.priority === 'high' ? '↑' : '↓'}</span> : null}
      <span className="ic-chip-actions">
        <button
          type="button"
          className="ic-mini ic-lock"
          aria-label={tag.locked ? text.unlock : text.lock}
          title={tag.locked ? text.unlock : text.lock}
          onClick={props.onToggleLock}
        >
          {tag.locked ? '🔒' : '🔓'}
        </button>
        {tag.locked ? null : (
          <>
            <button type="button" className="ic-mini" onClick={props.onBeginEdit}>{text.edit}</button>
            <button type="button" className="ic-mini ic-danger" onClick={props.onRemove}>{text.remove}</button>
          </>
        )}
      </span>
    </div>
  )
}

/** Panel styles. Only host theme tokens are used for chrome; nothing literal. */
export const INTENT_PANEL_STYLE = `
.ic-badge{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:2px 8px;margin:0 0 6px;border:0.5px solid var(--dsw-alias-border-l4,#d7dbe0);border-radius:999px;font-size:11px;color:var(--dsw-alias-label-tertiary,#7b818b);overflow:hidden}
.ic-badge-rev{flex:none;font-weight:600;color:var(--dsw-alias-brand-primary,#4c78ff)}
.ic-badge-tags{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ic-badge-lock{flex:none}
.ic-panel{font-size:13px;color:var(--dsw-alias-label-primary,inherit)}
.ic-summary{display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left;transition:background .15s}
.ic-summary:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04))}
.ic-summary-icon{display:inline-flex;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-summary-title{font-weight:500}
.ic-summary-counts{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#7b818b);font-size:12px}
.ic-chevron{display:inline-flex;color:var(--dsw-alias-label-tertiary,#7b818b);transition:transform .15s}
.ic-chevron-open{transform:rotate(180deg)}
.ic-board{padding:6px 10px 12px;display:flex;flex-direction:column;gap:10px}
.ic-subtitle{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-empty{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-group{display:flex;flex-direction:column;gap:6px}
.ic-group-title{margin:0;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-chips{display:flex;flex-wrap:wrap;gap:6px}
.ic-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 6px 3px 10px;border:0.5px solid var(--dsw-alias-border-l4,#d7dbe0);border-radius:999px;background:var(--dsw-alias-bg-layer-3,transparent)}
.ic-chip-locked{border-color:var(--dsw-alias-brand-primary,#4c78ff);background:var(--dsw-alias-bg-layer-2,rgba(76,120,255,.06))}
.ic-chip-editing{flex-direction:column;align-items:stretch;border-radius:10px;padding:8px;gap:6px;width:100%}
.ic-chip-label{font-weight:500}
.ic-chip-scope{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06));color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-scope-scene{opacity:.85}
.ic-chip-priority{font-size:11px;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-chip-actions{display:inline-flex;align-items:center;gap:2px}
.ic-mini{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#7b818b);font:inherit;font-size:11px;padding:2px 4px;border-radius:6px;cursor:pointer}
.ic-mini:hover{background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,inherit)}
.ic-danger:hover{color:var(--dsw-alias-label-error,#d33)}
.ic-add{appearance:none;align-self:flex-start;border:0.5px dashed var(--dsw-alias-border-l4,#d7dbe0);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;padding:4px 12px;cursor:pointer}
.ic-add:hover{border-color:var(--dsw-alias-brand-primary,#4c78ff);color:var(--dsw-alias-brand-primary,#4c78ff)}
.ic-form{display:flex;flex-direction:column;gap:6px;padding:8px;border:0.5px solid var(--dsw-alias-border-l4,#d7dbe0);border-radius:10px}
.ic-form-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.ic-input{box-sizing:border-box;width:100%;height:30px;padding:0 10px;font:inherit;font-size:12px;border:0.5px solid var(--dsw-alias-border-l4,#d7dbe0);border-radius:6px;background:var(--dsw-alias-bg-layer-3,transparent);color:inherit;outline:none}
.ic-input:focus{border-color:var(--dsw-alias-brand-primary,#4c78ff)}
.ic-input-inline{height:26px}
.ic-select{height:30px;padding:0 6px;font:inherit;font-size:12px;border:0.5px solid var(--dsw-alias-border-l4,#d7dbe0);border-radius:6px;background:var(--dsw-alias-bg-layer-3,transparent);color:inherit}
.ic-save{appearance:none;border:0;border-radius:6px;padding:5px 12px;background:var(--dsw-alias-label-primary,#111827);color:var(--dsw-alias-bg-layer-3,#fff);font:inherit;font-size:12px;cursor:pointer}
.ic-cancel{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#7b818b);font:inherit;font-size:12px;padding:5px 8px;cursor:pointer}
.ic-message{margin:0;font-size:12px;color:var(--dsw-alias-label-error,#d33)}
.ic-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:0.5px solid var(--dsw-alias-border-l2,#e8ebf0)}
.ic-prompt-toggle{appearance:none;border:0;background:transparent;color:var(--dsw-alias-brand-primary,#4c78ff);font:inherit;font-size:12px;padding:2px 0;cursor:pointer}
.ic-footer-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#7b818b)}
.ic-prompt{margin:0;padding:8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04));font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto}
`
