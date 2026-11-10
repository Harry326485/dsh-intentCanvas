# Contributing

Bug reports should include the DSH version, Node version, selected image provider & model, and the complete redacted tool error. Never include an API key.

Before opening a pull request, run:

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build          # also runs scripts/check-bundle.mjs
```

`node scripts/check-package.mjs` additionally packs the build and installs it into a temporary profile. It needs network access, so it runs in CI rather than on every local change.

## Where things live

| Area | Path |
|---|---|
| Intent tag model, compiler, guidance rules | `src/intent/model.ts`, `src/intent/guidance.ts` |
| Per-session tag document | `src/intent/store.ts`, `src/intent/service.ts` |
| Agent tools and their descriptions | `src/intent/tools.ts`, `src/intent/operations.ts` |
| Host HTTP route for the panel | `src/intent/route.ts` |
| Runtime context injected each turn | `src/intent/context.ts` |
| Offline `mock` provider | `src/intent/mock-provider.ts` |
| Tag panel | `src/client/intent-panel.tsx` |
| Provider adapters | `src/google.ts`, `src/openai-compatible.ts` |
| Shared constants | `src/shared.ts` |
| DSH registration | `src/index.ts` |
| Browser presentation | `src/client/index.tsx` |

Two rules that have already cost a full outage or a silent quality regression, so
they are enforced by tests:

1. **The Client factory id must equal `package.json` `name`.** `tsdown.config.ts`
   derives the banner from one `PACKAGE_ID` constant, `scripts/check-bundle.mjs`
   runs inside `pnpm run build`, and `tests/bundle-identity.spec.ts` asserts it.
   A rename must change the package name, `PACKAGE_ID`, and the route prefix
   together. See `docs/DESIGN.md`.
2. **Tool descriptions are prompt surface.** They must agree with
   `INTENT_RULES`: every generation tool requires the exact prompt returned by
   `compile_intent_prompt` and forbids rewriting it. `tests/index.spec.ts`
   asserts this.

## Maintainer notes

Saving settings on modern DSH requires the actually loaded `@deepseek-ai/schemastery >=3.18.4 <4`. The card distinguishes loading, missing host forms, remote connections that cannot persist, and incompatible schemas. Legacy DSH settings interfaces are retained. Check the dependencies resolved in the plugin profile when updating, as well as those in the source checkout.

`scripts/check-package.mjs` requires network access. It installs the current build's tarball and pinned published DSH 0.2 settings services in a temporary directory, then uses real React rendering to verify card state, the bundled save handler, profile file persistence, a fresh form, host restart, and actionable refusal with old schemastery. Image APIs, browser DOM, and RPC transport are outside this test. CI runs it on Windows and Linux.

### 维护者说明（中文）

新 DSH 的设置保存需要实际加载的 `@deepseek-ai/schemastery >=3.18.4 <4`。设置卡会区分加载中、宿主未提供设置、远程连接不可保存及依赖不兼容；旧 DSH 的设置接口仍保留。更新依赖时应检查插件所在 profile 的实际依赖，而不只检查源码目录。

`scripts/check-package.mjs` 需要网络，会在临时目录安装当前构建的插件 tarball 和指定版本的 DSH 0.2 设置服务，通过真实 React 渲染验证卡片状态和保存处理、配置文件写入、重新打开表单和宿主重启后的读取，并验证旧 schemastery 的明确拒绝提示。图片 API、浏览器 DOM 和 RPC 传输不属于此测试；CI 同时在 Windows 和 Linux 执行。
