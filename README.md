# IntentCanvas

Guided, intent-tag driven image generation for DeepSeekRuntime — built for users
who do not write prompts.

> IntentCanvas is a fork of [dsh-image-gen](https://github.com/shanliuling/dsh-image-gen).
> Providers, credentials, the gallery, editing, and the infinite canvas are
> inherited unchanged; IntentCanvas adds the tag model, the prompt compiler, the
> guidance rules, the provenance log, and a tag panel.

## Requirements

- DeepSeekRuntime `0.1.7-rc.2` or newer (the `dsh.bundle` patch format).
- Node.js `^22.19.0 || >=24.0.0` and pnpm 11, to build from source.
- An image provider credential — or nothing at all, with the offline `mock`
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

`cordis.patch.yml` ships with `provider: mock`, so a fresh install runs the whole
loop with no credential. Switch the provider in Settings → Plugins → IntentCanvas
when you are ready to draw for real.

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

**`mock`** — an offline provider that draws a deterministic PNG from the prompt
(a small bitmap font, no network, no credential). Same prompt → same image, so a
changed picture proves a changed prompt. It is a pipeline probe for demos, CI,
and pilot sessions, not an art generator.

Set the default provider in Settings → Plugins → IntentCanvas, or in
`cordis.patch.yml`:

```yaml
- insert:
    - id: intent-canvas
      name: intent-canvas
      config:
        provider: mock
```

## Development

```bash
pnpm install
pnpm run typecheck
pnpm test            # vitest: 73 files, 1024 tests
pnpm run build       # tsc + tsdown, then scripts/check-bundle.mjs
```

Intent state is stored per session under `$DSH_HOME/intent-canvas/sessions/`,
keyed by a SHA-256 prefix of the session id.

## Docs

- [`docs/DESIGN.md`](docs/DESIGN.md) — why the tag document is authoritative, the
  locking rules, the provenance model, and the deliberate non-goals.
- [`docs/VERIFICATION.md`](docs/VERIFICATION.md) — what was actually observed,
  including the two bugs found and fixed during the live run.
- [`docs/FIX_VERIFICATION.zh.md`](docs/FIX_VERIFICATION.zh.md) — constraint
  enforcement and one-image tag lifecycle fixes, with regression results.
- [`docs/MIDTERM_STUDY_KIT.zh.md`](docs/MIDTERM_STUDY_KIT.zh.md) — interview,
  pilot study, task cards, and midterm presentation guidance (Chinese).
- [`docs/LIVE_MODELSCOPE_TEST.zh.md`](docs/LIVE_MODELSCOPE_TEST.zh.md) — four-round
  real-image technical test using Qwen-Image-2.1-Turbo, with prompts and images.
- [`docs/BASELINE_COMPARISON.zh.md`](docs/BASELINE_COMPARISON.zh.md) — two no-plugin
  controls and their limitations; matched plain text showed no clear visual
  disadvantage in this exploratory run.
- [`artifacts/modelscope-20261111/`](artifacts/modelscope-20261111/) — twelve
  original images, comparison boards, exact prompts, and machine-readable results.
  These are scripted technical observations, not a user study or GUI validation.
- [`docs/providers.md`](docs/providers.md) · [`docs/providers.en.md`](docs/providers.en.md)
  — per-provider models, endpoints, and advanced fields.
- [`skills/intent-canvas/SKILL.md`](skills/intent-canvas/SKILL.md) — install,
  configure, verify, and troubleshoot from inside an agent session.

## License

Apache-2.0, inherited from dsh-image-gen. See `LICENSE`.
