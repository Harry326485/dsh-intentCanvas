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
        provider: google
        googleBackend: vertex
        googleModel: gemini-nano-banana-3
        googleLocation: global
```

The shipped default is Google Vertex AI with `gemini-nano-banana-3`. In DSH
0.3+, open the sidebar's **Plugins** entry (Chinese UI: **插件**) and then the
**IntentCanvas 意图画布** bundle under **Installed plugins**; the configuration
card is on that plugin's own page. (Older hosts show it under
Settings → Plugins.) On the card:

1. Choose **Vertex AI (API key)**.
2. Enter the Gemini platform API key. It is stored under the
   `GEMINI_API_KEY` credential reference. Leave the Google Cloud project ID
   (`googleProject`) empty: express mode needs only the API key. Only for a
   standard project-scoped API key fill the project ID (billing and
   `aiplatform.googleapis.com` enabled, Vertex AI User role) and keep the
   location `global` (`googleLocation`).
4. Keep the model `gemini-nano-banana-3` and the base endpoint
   `https://aiplatform.googleapis.com/v1beta1`.

The plugin sends `POST .../v1beta1/publishers/google/models/gemini-nano-banana-3:generateContent`
with `x-goog-api-key` when no project ID is set (express mode). With a project
ID it sends `POST .../v1beta1/projects/<project>/locations/global/publishers/
google/models/gemini-nano-banana-3:generateContent`. Regional endpoints are not
supported by this model. Switch **Google API** to **Gemini Developer API** only
when you want the older `generativelanguage.googleapis.com` Interactions/native
path or a relay.

Use `provider: mock` only to verify the whole flow with no credential: it draws
a deterministic PNG from the compiled prompt. Other real providers are
`openai`, `openai-compat`, `seedream`, `dashscope`, `xai`, `zhipu`, `comfyui`,
and the subscription channels.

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
