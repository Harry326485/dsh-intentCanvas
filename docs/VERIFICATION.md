# IntentCanvas — verification record

Environment: DeepSeekRuntime desktop, profile `desktop`, DSH `0.1.7-rc.2`,
Windows. No image API credential was available, so the offline `mock` provider
carried the end-to-end run.

## Automated tests

```
pnpm exec vitest run tests/intent
```

| File | Tests | Covers |
|---|---|---|
| `tests/intent/model.spec.ts` | 23 | normalization, duplicate detection, ordering, compilation, conflicts, grouping |
| `tests/intent/operations.spec.ts` | 26 | add/update/remove/lock, caps, agent suggestions, extraction, persistence, validation |
| `tests/intent/service.spec.ts` | 21 | compile+record, multi-turn series, clarification, conflicts, isolation, restart, history cap |
| `tests/intent/route.spec.ts` | 10 | snapshot, mutation, refusal reasons, force, cross-origin rejection, parser |
| `tests/intent/panel.spec.ts` | 6 | panel mounts, collapsed default, locale, token-only styles |
| `tests/bundle-identity.spec.ts` | 4 | factory id == package name, no hard-coded id, manifest client export |
| `tests/intent/mock-provider.spec.ts` | 5 | determinism, PNG validity, palette, file output |
| **new total** | **95** | |

Full suite: `pnpm exec vitest run` → **72 files, 1010 tests, all passing**. The
913 inherited tests still cover the fork's image pipeline; 14 of them were
rebranded from `dsh-image-gen` to `intent-canvas` (package id, routes, prompt
context names), and three assertions were updated because this plugin
deliberately adds tools, a route, and a third prompt context.

Two inherited failures were real robustness bugs, not just stale assertions:

- `promptCtx.systemPrompt.section` was called unconditionally. A host whose
  `dsh-system-prompt` generation exposes only `context` threw
  `section is not a function` and took the whole plugin fiber down. Both
  `context` and `section` are now probed before use.
- The generation path stamped `intent` onto the tool value while the output
  schema declared `additionalProperties: false` without that field, so every
  `generate_image` call failed validation. The field is now declared in both
  the single and batch schemas.

Notable assertions that encode product requirements rather than mechanics:

- a series of three different subjects keeps every style tag and the locked tag
  in all three prompts (`service.spec.ts`);
- editing a tag changes later prompts but not the stored earlier record;
- removing a tag drops it from later prompts while history keeps it;
- an agent edit on a locked tag is refused mid-series;
- the engine asks nothing once two style tags exist;
- a locked tag counts toward identity and never generates a question;
- concurrent `store.update` calls do not lose a write;
- corrupt JSON degrades to an empty document instead of failing the session.

## Installation

`plugin_manager install_bundle` on the workspace directory:

- `application: applied`, no warnings;
- profile `package.json` gained `intent-canvas: link:D:/develop/dsh-intentCanvas`;
- `cordis_inspect_query Config.listConfigs` shows one entry, id `intent-canvas`,
  status `schema`.

One side effect had to be repaired: pnpm moved the unrelated `dsh-junimo`
package to `node_modules/.ignored/` because it is not in the dependency tree. It
was moved back to `node_modules/dsh-junimo` and its `bin/junimo-mcp.exe`
confirmed present. **Anyone reinstalling this bundle in this profile should
re-check that package.**

## Live Host verification

Verified through real tool calls in the authoring session:

1. `intent_tags read` → empty document, version 0.
2. `intent_tags add` (水彩, locked) → version 1; the next model turn's runtime
   context contained the tag and its locked status.
3. `clarify_intent` → **bug found**: with one locked tag the engine returned
   `shouldAsk: false, reason: "Enough style constraints are present"`. Root
   cause: locked tags were excluded from the identity count. Fixed in
   `decideClarification`; after rebuild and reload the same call returned one
   focused `color` question with four clickable options.
4. `intent_tags update` on the locked tag → refused with
   `Tag "水彩" is locked. The user must unlock it first.`; the document did not
   change.
5. `compile_intent_prompt` → revision 1, tagVersion 2, lockedCount 1, prompt
   containing the mandatory block, the identity block, and the user request.
6. `generate_image` with that exact prompt → **bug found**:
   `tool "generate_image" returned invalid output: "value.intent" is not a
   declared property`. The output schema did not declare the provenance field
   the generation path now stamps. Added to both the single and batch schemas;
   rebuilt; generation then succeeded.
7. `record_intent_result` → `{ recorded: true, revision: 1 }`.
8. On-disk check of `$DSH_HOME/intent-canvas/sessions/<hash>.json`:
   `version=2 tags=2 prompts=1`, and the prompt record carried the produced
   attachment id — the prompt-to-image join worked.
9. Series continuity: `compile_intent_prompt` for a different subject
   (猫头鹰) returned the same mandatory + identity blocks with only the request
   changed; generation produced a second image from that prompt.
10. Tag edit → next prompt: after adding 柔和晨光 (lighting), the compiled
    preview gained `- soft diffused morning light` while the earlier prompt
    records were untouched (`tagVersion` stayed 2 on revisions 1–3).
11. Glyph fix: an earlier mock image rendered Chinese as `????`. After the
    fix, captions contain only the ASCII text and the `#HASH` stamp — verified
    in the rendered image.
12. `edit_image` on a generated image with the mock provider produced an edit
    image; the edit prompt has no matching compiled record, so it correctly
    carries no `intent` stamp instead of a wrong one.

Final persisted document for the session:

```
version=3 tags=3 nextRevision=4 changes=3
rev=1 tagVer=2 att=1 req=一只在森林里的狐狸
rev=2 tagVer=2 att=1 req=同一风格下换成一只猫头鹰
rev=3 tagVer=2 att=1 req=一只坐在窗台上的猫，晨光
changes: add 水彩 / add 莫兰迪配色 / add 柔和晨光
```

Every revision kept its own tag version and its own attachment, which is the
provenance property the HCI study depends on.

State also survived a bundle disable/enable cycle (the session document was
re-read and the runtime context showed the same tags).

## Client verification

- The panel is **live**: `Slots.listSubTree` on `conversation.composer.dock`
  lists `intent-canvas-tags` (order 4) beside the shipped `activity` and `usage`
  entries, with `active: true`. The Client half registered and mounted.
- The panel component was also rendered server-side (`tests/intent/panel.spec.ts`):
  it mounts without throwing, renders the collapsed summary with
  `aria-expanded="false"` and no board, renders English for an `en-US` locale,
  and its stylesheet references only `--dsw-alias-*` tokens with every class
  under the `ic-` prefix.
- The new route is gated exactly like the inherited ones: a credential-less
  request to `/plugins/intent-canvas/intent` returns the same `401` as
  `settings-health`, `storage-stats`, and `image`, so it sits behind the host's
  browser-auth boundary rather than bypassing it.

## Postmortem: DSH would not start (web boot failure)

After the first delivery the desktop app upgraded from the 0.1.7 line to
`@deepseek-ai/dsh-desktop 0.2.2-rc.1`, and the next launch failed with:

```
Error: web boot: 1 entry did not activate
intent-canvas: import failed (see console for the import error)
```

The renderer console named the real cause:

```
client-modules: duplicate factory registration for "dsh-image-gen"
(bundle executed twice without invalidate?)
```

**Root cause.** `tsdown.config.ts` hard-coded the Client banner
`window.__ModuleLoader__.load({ id: "dsh-image-gen", ... })` while the package,
and therefore the boot graph row, is `intent-canvas`. The module loader keys
factories by row id, so the `intent-canvas` row never became registered; the
loader treated that as a transport that produced nothing, retried the same batch
URL once, and the second execution threw the duplicate-registration error. That
error aborts the whole web boot, so one plugin's id mismatch prevented DSH from
starting at all.

**Fix.** The banner is generated from a single `PACKAGE_ID` constant, and the
build now runs `scripts/check-bundle.mjs`, which fails if the emitted factory id
differs from `package.json` `name`, if the loader call is not closed, if the
manifest does not export `./client` from `lib/client.js`, or if a display
resource is missing. `tests/bundle-identity.spec.ts` asserts the same contract
from the test suite, including that the config uses no hard-coded id literal.

**Verification after the fix.** Rebuilt, re-enabled the bundle, and confirmed on
the 0.2.2 runtime: the Host half activated (its prompt context and tools
responded), the Client half registered `intent-canvas-tags` in the composer dock
with `active: true`, and a tag add/remove round-trip succeeded. A cold restart by
the user is the remaining step that only they can perform.

**Correction to the first report.** That report said the panel "needs a page
refresh". That was wrong: the bundle had never registered at all, and the same
defect was crashing the boot. The earlier `active` slot listing showing only
`activity` and `usage` was evidence of the failure, not of a stale page.

## What was deliberately not built

- No cross-session tag library, tag merging UI, or automatic tag expiry. Each is
  a plausible v2 feature and none is needed for the core promise.
- No LLM-based tag extraction on the Host; extraction is a deterministic lexicon
  so an experiment can replay it exactly.

## Known limitations

- `conversation.composer.dock` is session-scoped, so the panel only renders
  inside a session — intentional, since tags are per-session.
- The panel polls instead of subscribing; the Host has no push channel for
  plugin-owned documents. Polling stops with the component.
- The mock provider's bitmap font is ASCII-only, so a Chinese request is dropped
  from the caption card and only the prompt hash distinguishes images. This was
  a deliberate fix: drawing unknown glyphs as `?` turned the caption into noise.
- The tag lexicon is small and bilingual on purpose. It is a fallback, not a
  classifier; the model is expected to add tags through the tool.
