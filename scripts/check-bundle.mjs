/**
 * Fail the build when the emitted bundles cannot be loaded by the Client module
 * loader.
 *
 * The loader keys factories by the boot graph row id, which is the package name.
 * A bundle whose `__ModuleLoader__.load({ id })` differs from the package name
 * leaves its row unregistered; the loader retries the batch URL, the script
 * executes twice, and the duplicate registration throws — which fails the entire
 * web boot, so the user cannot start DSH at all with the plugin enabled.
 *
 * That failure is invisible at build time and catastrophic at runtime, so it is
 * checked here instead of being discovered by a crash log.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const packageName = manifest.name

assert.ok(existsSync(join(root, 'lib', 'index.js')), 'lib/index.js is missing; run the build first')
assert.ok(existsSync(join(root, 'lib', 'client.js')), 'lib/client.js is missing; run the build first')

// 1. The client bundle's factory id must equal the package name.
const clientSource = await readFile(join(root, 'lib', 'client.js'), 'utf8')
const loadCall = /__ModuleLoader__\.load\(\{\s*id:\s*("(?:[^"\\]|\\.)*")/.exec(clientSource)
assert.ok(loadCall, 'lib/client.js does not call window.__ModuleLoader__.load with an id')
const factoryId = JSON.parse(loadCall[1])
assert.equal(
  factoryId,
  packageName,
  `lib/client.js registers factory id ${JSON.stringify(factoryId)} but the package is ${JSON.stringify(packageName)}; the module loader would fail the whole web boot`,
)
// A sourcemap build appends `//# sourceMappingURL=...` after the footer, and
// the emitted factory body is pretty-printed, so the structural check is that
// the last code line closes the loader call.
const clientTail = clientSource.trimEnd().replace(/(?:\r?\n\/\/[#@].*)+$/, '').trimEnd()
assert.equal(
  clientTail.endsWith('});'),
  true,
  'lib/client.js does not close the module loader call',
)
assert.equal(
  clientTail.includes('return module.exports;'),
  true,
  'lib/client.js does not return the factory exports',
)

// 2. The manifest must advertise the same client entry the bundle was built for.
assert.equal(manifest.dsh?.client?.platform, 'web', 'package.json must declare dsh.client.platform = "web"')
assert.equal(manifest.exports?.['./client']?.default, './lib/client.js', 'package.json must export ./client from lib/client.js')

// 3. Display resources the Plugin Manager reads must exist.
for (const file of ['icon.svg', 'locale/en.json', 'locale/zh.json', 'cordis.patch.yml']) {
  assert.ok(existsSync(join(root, file)), `${file} is missing from the bundle`)
}
const icon = await readFile(join(root, 'icon.svg'), 'utf8')
assert.ok(icon.includes('<svg'), 'icon.svg is not an SVG document')

// 4. Every file the patch and runtime reference must be listed for packing.
for (const entry of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg']) {
  assert.ok(manifest.files.includes(entry), `package.json files[] must include ${entry}`)
}

console.log(`bundle check passed: factory id ${JSON.stringify(factoryId)} matches package ${JSON.stringify(packageName)}`)
