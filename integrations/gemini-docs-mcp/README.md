# Gemini Docs MCP bundle

A configuration-only DeepSeekRuntime bundle that connects the official Gemini
documentation MCP server from Google's agent setup guide:

- Endpoint: <https://gemini-api-docs-mcp.dev>
- Tools: `mcp__geminiDocs__gemini_search_docs`, `mcp__geminiDocs__gemini_get_doc`
- Guide: <https://aistudio.google.com/docs/agent-setup-prompt.md>

Install it into the active profile from the repository root:

```
plugin_manager install_bundle target=<absolute path to integrations/gemini-docs-mcp>
```

Or open **Plugins → Add plugin** and pick this directory.

The server is reached over Streamable HTTP and needs no credential. If it is
temporarily unreachable, `failOnStartupError: false` keeps the rest of DSH
running; the MCP client reconnects automatically.
