# Gemini API setup for IntentCanvas

This project follows Google's agent setup guide:
<https://aistudio.google.com/docs/agent-setup-prompt.md>. The runtime path is
Vertex AI with a Gemini platform API key and **Gemini Nano Banana 3**
(`gemini-nano-banana-3`). Vertex AI express mode needs only the API key; a
Google Cloud project ID is optional.

## What is wired in this repository

| Guide step | Where it lives |
| --- | --- |
| Live Gemini documentation tools | [`integrations/gemini-docs-mcp/`](../integrations/gemini-docs-mcp/README.md) — a DSH configuration-only bundle for the official `https://gemini-api-docs-mcp.dev` Streamable HTTP server. It registers `gemini_search_docs` and `gemini_get_doc` under the `geminiDocs` namespace. |
| Official `gemini-api-dev` skill | Available from [google-gemini/gemini-skills](https://github.com/google-gemini/gemini-skills) (install locally if desired; not vendored in this repo). |
| Official Google Gen AI SDK | `@google/genai` is a dev dependency used by [`scripts/gemini-vertex-smoke.mjs`](../scripts/gemini-vertex-smoke.mjs) to verify a key end to end. |
| Runtime image protocol | [`src/google.ts`](../src/google.ts) speaks the documented Vertex AI REST `generateContent` contract directly. Keeping the runtime on `fetch` preserves custom proxy endpoints, bounded response reads, redaction, and the plugin's existing provider abstractions. |
| Key handling | The key is stored in DSH's credential store under `GEMINI_API_KEY` (or supplied by the DSH process environment); it is never written to plugin configuration. |

The Gemini Docs MCP bundle was installed into the active DSH profile during
setup (`plugin_manager install_bundle target=<checkout>/integrations/gemini-docs-mcp`).
The skill is installed project-locally.

## Runtime path

Express mode (the default when no project ID is set) needs only the API key:

```
POST https://aiplatform.googleapis.com/v1beta1/publishers/google/models/gemini-nano-banana-3:generateContent
x-goog-api-key: <GEMINI_API_KEY>
content-type: application/json

{
  "contents": [{ "role": "user", "parts": [{ "text": "<compiled prompt>" }] }],
  "generationConfig": {
    "candidateCount": 1,
    "responseModalities": ["TEXT", "IMAGE"],
    "imageConfig": { "aspectRatio": "1:1", "imageSize": "1K" }
  }
}
```

If a Google Cloud project ID is configured, the plugin uses the standard
project-scoped path instead:

```
POST https://aiplatform.googleapis.com/v1beta1/projects/<PROJECT_ID>/locations/global/publishers/google/models/gemini-nano-banana-3:generateContent
```

Editing sends the reference images as `inlineData` parts before the prompt.
Responses are read from `candidates[].content.parts[].inlineData.data` (or the
snake-case equivalent), with thought images skipped. The model is served only
from Vertex AI's `global` location.

The **Google API** setting can still switch to **Gemini Developer API**
(`googleBackend: gemini`) for the Interactions API or a native relay. Configs
that predate the Vertex backend and carry a non-Vertex endpoint keep that
backend automatically.

## API key

Create or copy a Gemini platform API key and paste it on the plugin page. The
default express-mode path sends it as `x-goog-api-key` and needs no project ID.

A standard project-scoped API key also works: enter the Google Cloud project ID
(billing enabled, `aiplatform.googleapis.com` enabled, caller granted the
**Vertex AI User** role, `roles/aiplatform.user`). Regional endpoints are not
supported by `gemini-nano-banana-3`; keep the location `global`.

The key is read from `GEMINI_API_KEY` by DSH's credential service. To check the
process environment without printing the value:

```powershell
if ($env:GEMINI_API_KEY) { 'GEMINI_API_KEY is set' } else { 'GEMINI_API_KEY is not set' }
```

## Configure IntentCanvas

In DSH 0.3+, plugin configuration lives on the plugin's own page: open the
sidebar's **Plugins** entry (Chinese UI: **插件**), then **Installed plugins →
IntentCanvas 意图画布** (Chinese: **已安装插件**). The IntentCanvas settings
card is on that page, between the description and the plugin rows. Older hosts
show the same card under Settings → Plugins.

1. **Google API**: `Vertex AI (API key)` (the default).
2. **API key**: paste the Gemini platform API key.
3. **Google Cloud project ID**: leave **empty** for express mode; only needed
   for a standard project-scoped API key.
4. **Location**: `global` (only used together with a project ID).
5. **Endpoint / Base URL**: `https://aiplatform.googleapis.com/v1beta1` (the default).
6. **Model**: `gemini-nano-banana-3` (the default; **Fetch models** can also
   discover it).

The shipped [`cordis.patch.yml`](../cordis.patch.yml) already selects this
provider, backend, model, and location. Only the API key is required; the
project ID is optional.

## Verify

```powershell
# Optional: verify the key with the official SDK (express mode)
$env:GEMINI_API_KEY = '...'
node scripts/gemini-vertex-smoke.mjs gemini-smoke.png

# Only for a project-scoped key:
$env:GOOGLE_CLOUD_PROJECT = 'my-project'
```

Then use **Test connection** in the plugin settings (express mode sends a cheap
`countTokens` request for the selected model with the same key; a project-scoped
key probes the Vertex publisher-model list), or ask for an image in a session. The
plugin exposes 1K / 2K / 4K through the workbench and tools; 8K is intentionally
not offered because it requires a streaming/Cloud Storage output path and a
longer timeout than the plugin's inline attachment flow provides.

## Project rules file

Google's guide asks for explicit confirmation before adding Gemini API coding
guidelines to `AGENTS.md`. This setup does not create or modify that file; add
the guidelines only after the developer confirms.
