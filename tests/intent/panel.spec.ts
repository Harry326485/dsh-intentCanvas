import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { IntentTagPanel, INTENT_PANEL_STYLE } from '../../src/client/intent-panel'

/**
 * Smoke tests for the panel renderer.
 *
 * The live panel cannot be captured without browser control, so this at least
 * proves the component module evaluates, its first render does not throw, and
 * the surface it promises (summary line, collapsed default) is present in the
 * markup. Server rendering runs the initial render only, which is exactly the
 * state a user sees on mount.
 */
describe('intent panel rendering', () => {
  it('renders nothing without a session', () => {
    const html = renderToStaticMarkup(createElement(IntentTagPanel, {}))
    expect(html).toBe('')
  })

  it('renders the collapsed summary on first paint', () => {
    const html = renderToStaticMarkup(createElement(IntentTagPanel, { sessionId: 'session-1' }))
    expect(html).toContain('ic-panel')
    expect(html).toContain('ic-summary')
    expect(html).toContain('意图标签')
    // Collapsed by default: the board must not be in the initial markup.
    expect(html).not.toContain('ic-board')
  })

  it('uses aria-expanded to describe its collapsed state', () => {
    const html = renderToStaticMarkup(createElement(IntentTagPanel, { sessionId: 'session-1' }))
    expect(html).toContain('aria-expanded="false"')
  })

  it('renders English when the locale says so', () => {
    const html = renderToStaticMarkup(createElement(IntentTagPanel, {
      sessionId: 'session-1',
      locale: { getSnapshot: () => ({ active: 'en-US' }) },
    }))
    expect(html).toContain('Intent tags')
  })

  it('ships styles that reference only theme tokens for chrome', () => {
    expect(INTENT_PANEL_STYLE).toContain('--dsw-alias-label-primary')
    expect(INTENT_PANEL_STYLE).toContain('--dsw-alias-border-l4')
    // No literal hex colors in panel chrome: every color comes from a token
    // with a token fallback, so light and dark both resolve through the host.
    const literalColors = INTENT_PANEL_STYLE.match(/(?:color|background|border-color)\s*:\s*#[0-9a-f]{3,8}/gi) ?? []
    expect(literalColors).toEqual([])
  })

  it('anchors the expanded board above its trigger as a fixed popover', () => {
    // Mirrors the composer's context-occupancy dialog: fixed, portaled, anchored
    // above the pill, with position-try fallbacks when space runs out.
    expect(INTENT_PANEL_STYLE).toContain('position:fixed')
    expect(INTENT_PANEL_STYLE).toContain('bottom:calc(anchor(top) + 8px)')
    expect(INTENT_PANEL_STYLE).toContain('position-try-fallbacks:--ic-board-window')
    expect(INTENT_PANEL_STYLE).toContain('@position-try --ic-board-opposite')
  })

  it('scopes every class under the plugin prefix', () => {
    const classes = INTENT_PANEL_STYLE.match(/^\.[a-z0-9-]+/gim) ?? []
    expect(classes.length).toBeGreaterThan(5)
    for (const name of classes) expect(name.startsWith('.ic-')).toBe(true)
  })
})
