# IntentCanvas — design decisions

This file records the decisions that shape the product, so an HCI study can
reproduce them and a future maintainer can tell a deliberate constraint from an
accident.

## What this plugin is

IntentCanvas is a fork of [`dsh-image-gen`](https://github.com/shanliuling/dsh-image-gen)
that adds one mechanism on top of an already working image pipeline:

> The agent maintains a set of **visual, editable, persistent semantic tags**
> (Intent Tags) and every prompt is **compiled** from them.

Everything about generation, providers, credentials, the gallery, editing, and
the infinite canvas is inherited unchanged. The new work is the tag model, the
compiler, the guidance rules, the provenance log, and the panel.

## Why the tag document is authoritative

A chat-only agent forgets constraints: by the fourth turn the "watercolor" from
turn one is buried under three screens of conversation, and the model
re-invents a prompt. The fix is structural rather than persuasive:

- tags live in a **per-session document** on the Host, not in the message log;
- `compile_intent_prompt` is the only way to produce a prompt, and it always
  reads the current document;
- locked tags are emitted in a `[Mandatory constraints]` block the model is
  told not to drop;
- the compiled prompt and the tag snapshot are stored **before** generation, so
  a failed request still leaves an auditable record.

The session log remains the source of truth for the conversation. The tag
document is plugin-owned state stored under `$DSH_HOME/intent-canvas/sessions/`,
keyed by a SHA-256 prefix of the session id, so sessions cannot read each
other's tags.

## Scope: durable style vs. this round

Two scopes, and the distinction is load-bearing:

| Scope | Meaning | Prompt block | Expected lifetime |
|---|---|---|---|
| `style` | Series identity | `[Consistent visual identity]` | Many generations |
| `scene` | This picture | `[This image]` | One generation |

A series with one identity is therefore "keep the style tags, change the scene
tags" — a mechanical operation, not a judgement call.

## Locking

A locked tag is a hard constraint:

- `intent_tags` `update`/`remove`/`setLocked(false)` are **refused** with a
  reason the model can relay;
- the panel requires an explicit unlock click before it offers edit or delete;
- the tool schema has no `force` field, so the model has no path around it;
- the panel's own mutation endpoint accepts `force`, because a user click *is*
  the authorization the lock exists to require.

`detectConflicts` blocks when a request negates a locked tag ("不要水彩" against
a locked 水彩), which is the one case where silently regenerating would erase a
constraint the user deliberately froze.

## Clarification: ask once, ask well

`decideClarification` is a pure function so an experiment can replay exactly
which question a participant saw:

- **0 style tags** → ask about style (4 clickable options);
- **1 style tag** → ask exactly one follow-up about the highest-value open
  category, never about the category already present;
- **2+ style tags** → generate without interrupting.

Locked tags count as settled identity but never generate a question. This was
corrected during verification: the first implementation excluded locked tags
from the count, so one locked tag looked like "no style at all" and the engine
wrongly reported "enough constraints are present".

Questions always come with clickable options (`ClarifyOption` carries the tag it
would create), so a non-expert never has to write a prompt phrase.

## Prompt compilation

`compilePrompt` is deterministic and ordered:

1. locked tags (strongest constraint first),
2. style-scope tags,
3. scene-scope tags,
4. the user's own words, last, so their latest intent is never buried.

Ordering inside each block: priority, then category (a fixed display order),
then tag id. The same document and request therefore always produce byte-identical
prompts, which is what makes prompt-to-image provenance meaningful.

## Provenance

Every compile creates a `PromptRecord` holding the prompt, the full tag
snapshot, the tag version, and the revision number. After generation the Host
stamps the image with `intent: { revision, tagVersion, tags, locked }`.

The stamp is applied **automatically** by the generation path, matching the
newest stored record whose prompt equals the prompt actually sent. `record_intent_result`
exists as an explicit tool, but attribution does not depend on the model
remembering to call it — a model that forgets still produces a traceable image.

The gallery item carries `intentRevision` and `intentTags`, and the image card
renders a `#revision` badge. For an HCI study this is the join key between
condition, prompt, and stimulus.

## UI surface

The panel registers in `conversation.composer.dock` — an ambient slot the host
already allocates below the composer, so it needs no overlay, no DOM writes, and
no layout fight with host controls.

- Collapsed by default: one line with tag count, style count, and lock count.
- Expanded: category groups, chips with lock/edit/delete, an add form, and an
  optional tag compilation preview (without the per-turn request).
- Chrome uses only `--dsw-alias-*` theme tokens; no literal colors, so light and
  dark both work.
- The panel polls the Host (2.5 s expanded, 8 s collapsed) because the agent
  writes the same document through its tools; the conversation and the panel
  must not disagree.

## Mock provider

No credential exists in the verification environment, and requiring one would
make the plugin untestable. `provider: mock` renders a deterministic PNG from
the prompt using a dependency-free encoder (a small bitmap font plus
`node:zlib`). Same prompt → same image, so a changed picture proves a changed
prompt. The `#HASH` stamp in the corner is the prompt fingerprint.

This is a pipeline probe, not an art generator; it is labelled as such in
settings and in the drawing itself.

## Bundle identity is a hard constraint

The Client module loader keys bundle factories by the **boot graph row id**, which
is the package name. A bundle whose `__ModuleLoader__.load({ id })` differs from
the package name does not merely fail to register:

1. the row stays unregistered, so the loader retries the batch URL once;
2. the second execution calls `register` again;
3. `register` throws `duplicate factory registration`;
4. that throw fails the **entire web boot**, so DSH does not start at all.

This shipped once (a hard-coded `id: "dsh-image-gen"` left over from the fork) and
cost a full app outage. The banner is now generated from one `PACKAGE_ID`
constant, `scripts/check-bundle.mjs` runs as part of `pnpm build`, and
`tests/bundle-identity.spec.ts` asserts the same contract. Any future rename must
change `package.json` `name`, `PACKAGE_ID`, and the route prefix together.

## Tool descriptions are prompt surface

The generation tools are registered by this plugin, so their descriptions are
part of the prompt the model reads — and they must agree with `INTENT_RULES`.
The fork originally inherited a description telling the model to "give a complete
visual prompt including subject, composition, style, lighting"; IntentCanvas says
the opposite ("never write the final prompt from scratch"). Two contradicting
instructions in one context is exactly how a durable style tag gets dropped.

All three generation tools now state that the prompt **must** be the exact string
returned by `compile_intent_prompt`, and their `prompt` parameters say so too.
`find_inspiration` likewise presents its hits as reference material to translate
into tags, not as prompts to paste. `tests/index.spec.ts` asserts this contract:
every generation tool mentions the compiler, forbids rewriting, and never asks
for a hand-written prompt.

## Deliberate non-goals (v1)

- No tag **merge** UI: duplicates are refused instead, which is cheaper and
  keeps the document honest.
- No cross-session tag library: the product promise is per-session isolation.
- Scene tags expire on successful generation, not on a timer: unchanged,
  unlocked scene tags from the accepted snapshot are removed; failures retain
  them for retry, locked tags persist, and edits made in flight survive. Scene
  categories temporarily override unlocked style defaults for one picture.
- No LLM-based tag extraction on the Host: `extractTags` is a deterministic
  lexicon so results are reproducible; the model is expected to refine tags
  through the tool.
