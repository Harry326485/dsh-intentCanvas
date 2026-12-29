# IntentCanvas

Guided, intent-tag driven image generation for DeepSeekRuntime — built for users
who do not write prompts.

> IntentCanvas is a fork of [dsh-image-gen](https://github.com/shanliuling/dsh-image-gen).
> Providers, credentials, the gallery, editing, and the infinite canvas are
> inherited unchanged; IntentCanvas adds the tag model, the prompt compiler, the
> guidance rules, the provenance log, and a tag panel.

## Requirements

- DeepSeekRuntime `0.3.0-rc.4` or newer (the `dsh.bundle` patch format and React 19 client runtime).
- Node.js `^24.22.3 || >=26.13.1` and pnpm 11, to build from source.
- For the default provider: a Gemini platform API key. The default is Vertex AI
  express mode and needs only the key; a Google Cloud project with billing, the
  Vertex AI API (`aiplatform.googleapis.com`) enabled, and a standard key with
  the **Vertex AI User** role also work when entered as a project ID.
- Or any other supported provider — or nothing at all, with the offline `mock`
  provider.

## Install

Installing a bundle from a path does not build it, so build first:

```bash
pnpm install
pnpm run build      # tsc + tsdown → lib/index.js, lib/client.js
```

Then install the checkout into the active profile:

```
plugin_manager install_bundle target=<absolute path to this checkout>
```

Reload DSH afterwards: the Client half loads at page boot, so a page opened
before installation will not show the tag panel.

`cordis.patch.yml` ships with the real Google provider configured for Vertex AI
and Nano Banana 3 (`provider: google`, `googleBackend: vertex`,
`googleModel: gemini-nano-banana-3`). Add your Google Cloud API key and project
on the **Plugins → IntentCanvas 意图画布** page in the sidebar (DSH 0.3+ keeps
plugin configuration on the plugin's own page, not under Settings). No source
edit is needed to switch models or providers.

## Quick start

Say what you want in plain language — "a fox in a forest, watercolour" — and the
agent:

1. reads the session's tags, adding the ones it can infer;
2. asks **at most one** clickable question, and only if the look is still
   ambiguous;
3. compiles the prompt from the tags and generates from it verbatim;
4. stamps the picture with the revision that produced it.

Then "same style, an owl instead" keeps the watercolour and changes only the
subject. To freeze a decision, lock its tag in the panel: the agent can no longer
edit, remove, or unlock it.

## The idea

A chat-only image agent forgets. By the fourth turn the "watercolor" from turn
one is buried, and the model re-invents a prompt. IntentCanvas makes the
constraints structural:

- the agent maintains **visual, editable, persistent semantic tags**;
- every prompt is **compiled** from those tags, never written free-hand;
- **locked** tags are hard constraints the agent cannot touch;
- each picture is stamped with the **prompt revision** that produced it.

## Workflow

```
user speaks plainly
        │
        ├─ intent_tags (read / add / update / lock)
        ├─ clarify_intent        → only when the look is still ambiguous
        ├─ compile_intent_prompt → prompt + revision, from the tags
        ├─ generate_image        → the compiled prompt, verbatim
        └─ record_intent_result  → image ↔ revision
```

## Tags

| Field | Values |
|---|---|
| category | style, color, lighting, composition, subject, scene, mood, medium, detail |
| scope | `style` (durable series identity) · `scene` (one successful picture; retained if locked) |
| priority | high, normal, low |
| locked | hard constraint; the agent may not edit, remove, or unlock it |

Compiled prompts are ordered: locked → style → scene → the user's own words, so
their latest intent is never buried under stored constraints.

An unlocked scene tag temporarily overrides unlocked style defaults in its
category (for example, moonlight for one picture instead of soft lighting).
After a successful image or edit, unchanged unlocked scene tags are removed;
failed calls retain them for retry. The next picture uses the style defaults
again. Locked tags persist until the user unlocks them in the panel. Re-add
scene details needed for a later picture; changing a subject should not keep
the previous subject implicitly.

Conversation generation, batch generation and editing validate the exact
compiled prompt and current tag version before provider work. Missing,
altered, stale or blocked prompts require compilation again. An accepted batch
uses the snapshots validated before its first provider call. Locking protects
tag state; it does not guarantee that the image model draws every constraint.

## Clarification

Asks at most one question, with clickable options, and only when it changes the
result:

- no style tag → ask about style;
- one style tag → ask one follow-up about the highest-value open category;
- two or more → generate without interrupting.

Locked tags count as settled identity and never generate a question.

## Panel

The tag board sits in the composer dock: collapsed to one summary line, expands
to category groups with lock / edit / delete per tag, an add form, and an
optional tag compilation preview (without the turn's request). Prompt history
records the full request and prompt for each revision. It reads the same Host document the agent
writes, so conversation, panel, and gallery always agree.

## Providers

All dsh-image-gen providers are available (Gemini, OpenAI, OpenAI-compatible
relays, Seedream, DashScope, xAI, Zhipu, ComfyUI, subscription accounts), plus:

**`google`** — defaults to **Vertex AI** with an API key and
**Gemini Nano Banana 3** (`gemini-nano-banana-3`). Text generation and image
editing both call the global `generateContent` endpoint. Leave the project ID
empty to use express mode, which needs only the API key:

```
POST https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-nano-banana-3:generateContent
x-goog-api-key: <GEMINI_API_KEY>
```

If you enter a Google Cloud project ID, the plugin uses the standard
project-scoped path instead:

```
POST https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google/models/gemini-nano-banana-3:generateContent
```

The request uses the native protocol (`contents` + `generationConfig`, with
`responseModalities: ["TEXT", "IMAGE"]` and `imageConfig` for aspect ratio and
1K/2K/4K size). The same path handles `edit_image`: reference images are sent
as inline data before the compiled prompt. The model is available only from
Vertex AI's `global` location.

To configure it:

1. In the sidebar open **Plugins → Installed plugins → IntentCanvas 意图画布**
   (DSH 0.3+; older hosts show it under Settings → Plugins). On the plugin
   page choose **Vertex AI (API key)**, leave the **Google Cloud project ID**
   empty (express mode), and enter the API key. The key is stored under the
   `GEMINI_API_KEY` credential reference (DSH's credential store, or the
   `GEMINI_API_KEY` environment variable of the DSH process); it is never
   written to the plugin config.
2. Optionally, to use a standard project-scoped API key instead, enter the
   **Google Cloud project ID** (the project needs billing and
   `aiplatform.googleapis.com` enabled; grant the caller the Vertex AI User
   role, `roles/aiplatform.user`) and keep the location `global`.
3. Leave the model as `gemini-nano-banana-3` (or pull the model list). The
   default endpoint base is `https://aiplatform.googleapis.com/v1beta1`.

The same row also offers **Gemini Developer API** (`generativelanguage.googleapis.com`)
for the older Interactions API or native `generateContent` through a relay.
Existing Gemini/relay configs keep that backend automatically.

**`mock`** — an offline provider that draws a deterministic PNG from the prompt
(a small bitmap font, no network, no credential). Same prompt → same image, so a
changed picture proves a changed prompt. It is a pipeline probe for demos, CI,
and pilot sessions, not an art generator. It is no longer the default; select it
only when you want to exercise the tag pipeline without a network call.

Set the default provider on the sidebar's Plugins → IntentCanvas page, or in
`cordis.patch.yml`:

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

## Development

```bash
pnpm install
pnpm run typecheck
pnpm test            # vitest: 74 files, 1062 tests
pnpm run build       # tsc + tsdown, then scripts/check-bundle.mjs
```

To verify a Gemini platform API key with the official `@google/genai` SDK
(separate from the plugin's own REST adapter; set `GOOGLE_CLOUD_PROJECT` only
for a project-scoped key):

```bash
GEMINI_API_KEY=... node scripts/gemini-vertex-smoke.mjs gemini-smoke.png
```

[`integrations/gemini-docs-mcp/`](integrations/gemini-docs-mcp/README.md)
is a DSH bundle for the live Gemini Docs MCP server used while implementing
this integration.

Intent state is stored per session under `$DSH_HOME/intent-canvas/sessions/`,
keyed by a SHA-256 prefix of the session id.

## Docs

- [`docs/GEMINI_SETUP.md`](docs/GEMINI_SETUP.md) — Google's agent setup guide
  applied to this project: MCP docs server, official skill/SDK, Vertex AI key,
  project, model, and verification steps.
- [`docs/DESIGN.md`](docs/DESIGN.md) — why the tag document is authoritative, the
  locking rules, the provenance model, and the deliberate non-goals.
- [`docs/VERIFICATION.md`](docs/VERIFICATION.md) — what was actually observed,
  including the two bugs found and fixed during the live run.
- [`docs/FIX_VERIFICATION.zh.md`](docs/FIX_VERIFICATION.zh.md) — constraint
  enforcement and one-image tag lifecycle fixes, with regression results.
- [`docs/providers.md`](docs/providers.md) · [`docs/providers.en.md`](docs/providers.en.md)
  — per-provider models, endpoints, and advanced fields.
- [`skills/intent-canvas/SKILL.md`](skills/intent-canvas/SKILL.md) — install,
  configure, verify, and troubleshoot from inside an agent session.

## License

Apache-2.0, inherited from dsh-image-gen. See `LICENSE`.
