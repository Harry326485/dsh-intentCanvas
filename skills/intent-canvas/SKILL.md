---
name: intent-canvas
description: Install, configure, verify, or troubleshoot IntentCanvas (the intent-tag driven image generation plugin) in a DeepSeekRuntime profile. Use when a user wants guided image generation for non-experts, asks about intent tags, locked style constraints, or why generated images keep losing their style.
---

# IntentCanvas

IntentCanvas is an image-generation Bundle. It ships a Host half (tag store,
prompt compiler, agent tools, HTTP routes) and a Client half (the tag panel in
the composer dock).

## Install

From a local checkout:

```
plugin_manager install_bundle target=<absolute path to the checkout>
```

The profile's `package.json` gains a `link:` dependency and the bundle joins
`dsh.profile.bundles`. No build step runs during installation, so build first:

```sh
pnpm install
pnpm run build      # emits lib/index.js and lib/client.js
```

**Check after installing**: pnpm may relocate an unrelated package that is not
in the dependency tree to `node_modules/.ignored/`. If a previously installed
plugin disappears, move it back and confirm its entry points exist.

## Configure

Default provider lives in the plugin row:

```yaml
- insert:
    - id: intent-canvas
      name: intent-canvas
      config:
        provider: mock
```

Use `provider: mock` to verify the whole flow with no credential: it draws a
deterministic PNG from the compiled prompt. Switch to a real provider
(`google`, `openai`, `openai-compat`, `seedream`, `dashscope`, `xai`, `zhipu`,
`comfyui`, or a subscription channel) and set its key in
Settings → Plugins → IntentCanvas.

## Verify

1. `cordis_inspect_query` `Config.listConfigs` with `name: intent-canvas` shows
   one entry.
2. Ask the agent to draw something. It should call `intent_tags`,
   `clarify_intent`, `compile_intent_prompt`, `generate_image`, then
   `record_intent_result`.
3. The runtime context of the next turn should list the tags under
   `Intent tags (version N)`.
4. The session document appears at
   `$DSH_HOME/intent-canvas/sessions/<sha256-prefix>.json`.
5. The tag panel renders in the composer dock **after a page refresh**: the
   Client bundle loads at page boot, so a page open before installation will
   not show it.

## Troubleshoot

- **DSH will not start / "web boot: 1 entry did not activate"**: almost always a
  Client factory-id mismatch. The renderer console shows
  `client-modules: duplicate factory registration for "<old-id>"`. The bundle's
  `window.__ModuleLoader__.load({ id })` must equal the package name exactly;
  anything else leaves the graph row unregistered, the loader retries the batch,
  and the second execution throws — which fails the whole boot. Run
  `node scripts/check-bundle.mjs` and compare the id with `package.json` `name`.
  Recover by disabling the bundle, rebuilding, then re-enabling.
- **Panel missing**: confirm `Slots.listSubTree` on `conversation.composer.dock`
  lists `intent-canvas-tags`. If it does not, the Client bundle failed to load;
  check the renderer console rather than assuming a stale page.
- **`section is not a function`**: the host's `dsh-system-prompt` generation
  lacks `section`. IntentCanvas probes for it, so this indicates a mismatched
  bundle build.
- **Agent writes prompts by hand**: check that the `intent-canvas:rules`
  prompt section is present; without it the model may skip the compiler.
- **Locked tag cannot be changed**: that is the design. The user unlocks it in
  the panel; the agent has no path around it.

## Remove

```
plugin_manager remove_bundle target=intent-canvas
```

Tag documents under `$DSH_HOME/intent-canvas/` are left in place; delete them
only when the user asks.
