/** Standalone host and browser bundle outputs. */
import type { UserConfig } from 'tsdown'

const CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  // DSH 0.3.0 serves React 19 through its shared module table. Leave both
  // ReactDOM entry points to that same table: bundling the React 18 copy that
  // tldraw was installed with makes it read the React 19 internals that no
  // longer exist, aborting the whole client bundle before apply() runs.
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-slots/client',
]

/**
 * The factory id must equal the package name exactly.
 *
 * The Client module loader keys factories by the boot graph row id (the package
 * name). A bundle that registers under any other id leaves its row unregistered,
 * so the loader retries the batch URL, the script executes a second time, and
 * `register` throws `duplicate factory registration` — which fails the whole web
 * boot, not just this plugin.
 */
const PACKAGE_ID = 'intent-canvas'

const host: UserConfig = {
  name: PACKAGE_ID,
  entry: ['lib/types/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
}

const client: UserConfig = {
  name: `${PACKAGE_ID}/client`,
  entry: { client: 'lib/types/client/index.js' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  dts: false,
  sourcemap: true,
  clean: false,
  external: CLIENT_EXTERNALS,
  noExternal: (id: string) => CLIENT_EXTERNALS.includes(id) ? undefined : true,
  // The host webview has no `process` global; CJS deps (e.g. zustand via the
  // client runtime) read NODE_ENV at runtime, so bake it in at build time.
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    // Baked at build time; the canvas logs it so stale host caches are provable.
    __CANVAS_BUILD_TS__: JSON.stringify(new Date().toISOString()),
  },
  alias: {
    'lucide-react': 'lucide-react/dist/esm/lucide-react.mjs',
  },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
}

export default [host, client]
