import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Bundle identity guard.
 *
 * The DSH Client module loader keys factories by the boot graph row id, which is
 * the package name. When a bundle's `__ModuleLoader__.load({ id })` differs from
 * the package name, the loader never sees its row registered: it retries the
 * batch URL, the script executes a second time, and `register` throws
 * `duplicate factory registration`. That error fails the entire web boot, so an
 * id mismatch does not degrade one plugin — it prevents DSH from starting.
 *
 * This is a build-configuration bug, invisible to unit tests of src, so it is
 * asserted here against the real files.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)))

async function packageName(): Promise<string> {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { name: string }
  return manifest.name
}

describe('bundle identity', () => {
  it('declares the same package id the build emits', async () => {
    const name = await packageName()
    const config = await readFile(join(root, 'tsdown.config.ts'), 'utf8')
    const declared = /const PACKAGE_ID = '([^']+)'/.exec(config)
    expect(declared, 'tsdown.config.ts must declare PACKAGE_ID').not.toBeNull()
    expect(declared?.[1]).toBe(name)
  })

  it('builds the client banner from that id rather than a literal', async () => {
    const config = await readFile(join(root, 'tsdown.config.ts'), 'utf8')
    expect(config).toContain('id: ${JSON.stringify(PACKAGE_ID)}')
    // A hard-coded literal is exactly how the original mismatch shipped.
    expect(config).not.toMatch(/__ModuleLoader__\.load\(\{\s*id:\s*"/)
  })

  it('emits a client bundle whose factory id matches the package name', async () => {
    const clientPath = join(root, 'lib', 'client.js')
    if (!existsSync(clientPath)) return // `pnpm build` produces it; src tests do not.
    const name = await packageName()
    const source = await readFile(clientPath, 'utf8')
    const call = /__ModuleLoader__\.load\(\{\s*id:\s*("(?:[^"\\]|\\.)*")/.exec(source)
    expect(call, 'lib/client.js must call __ModuleLoader__.load with an id').not.toBeNull()
    expect(JSON.parse(call?.[1] ?? 'null')).toBe(name)
  })

  /**
   * DSH 0.3.0 provides React 19 through its shared module table. ReactDOM 18,
   * pulled in by tldraw and bundled when it is not externalized, reads the
   * React internals that React 19 removed and aborts the whole client factory
   * before apply() can register the tag panel. Keep both ReactDOM entry points
   * on the host's module table and never ship the React 18 copy again.
   */
  it('leaves ReactDOM to the DSH shared module table instead of bundling React 18', async () => {
    const config = await readFile(join(root, 'tsdown.config.ts'), 'utf8')
    expect(config).toMatch(/'react-dom'/)
    expect(config).toMatch(/'react-dom\/client'/)
    const clientPath = join(root, 'lib', 'client.js')
    if (!existsSync(clientPath)) return
    const source = await readFile(clientPath, 'utf8')
    expect(source).toMatch(/require\(["']react-dom["']\)/)
    expect(source).toMatch(/require\(["']react-dom\/client["']\)/)
    expect(source).not.toContain('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED')
    expect(source).not.toContain('react-dom@18.')
  })

  it('exports the client entry the manifest advertises', async () => {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
      exports: Record<string, { default: string } | string>
      dsh: { client: { platform: string } }
    }
    expect(manifest.dsh.client.platform).toBe('web')
    const client = manifest.exports['./client']
    expect(typeof client === 'string' ? client : client?.default).toBe('./lib/client.js')
  })

  /**
   * The settings card binds `configForms` to IMAGE_GENERATION_ENTRY_ID. A stale
   * id there does not throw: the card silently falls back to a degraded scope,
   * so every endpoint and API-key field becomes read-only with no error. That is
   * worse than a crash for a user trying to configure a provider, so the id is
   * asserted against the actual patch row.
   */
  it('binds plugin settings to the real composition row id', async () => {
    const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
    const rows = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map(match => match[1])
    expect(rows.length).toBeGreaterThan(0)
    const shared = await import('../src/shared')
    expect(shared.IMAGE_GENERATION_ENTRY_ID).toBe(rows[0])
    expect(shared.IMAGE_GENERATION_NAMESPACE).toBe(rows[0])
  })
})
