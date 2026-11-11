# IntentCanvas 当前版本与真实模型测试报告

日期：2026-11-11（Asia/Shanghai）。源码基线：`28ecc8e`。测试前 Git 工作区干净；本轮新增测试脚本与测试产物，未修改产品源码、未安装插件或更改当前 GUI 配置。

**结果：完整自动化测试 73 个文件、1024 项全部通过；使用 ModelScope 的 Qwen/Qwen-Image-2.1-Turbo 完成四轮真实图片生成，4/4 成功。临时光线覆盖、成功后场景清理和长期默认恢复均在本次记录中得到核对。**

## 本轮实际覆盖范围

实际调用仓库当前 `IntentService`，按预设任务写入标签，使用其真实编译、生成准入校验和图片关联/场景清理逻辑，再通过独立脚本调用用户提供的 ModelScope 异步 API。

标签与类别由脚本明确指定，未通过聊天 LLM 自动提取。图片下载后的 SHA-256 用作脚本测试附件标识，未写入真实 DSH 附件库。此次不是当前 GUI 中的完整聊天→Agent 工具→插件 provider→图库端到端运行，也不是用户研究或 A/B 对比。

用户提供的示例是带参考狗图的图片编辑请求。本轮沿用其鉴权、提交与轮询协议，执行研究计划中的文生图系列任务，提交字段只有 `model` 和 `prompt`，没有上传参考图或测试戴帽编辑。共提交四次生成请求，没有重生成、没有挑选多个候选。没有指定 seed、size、quality 或 LoRA；实际四张均为 760×1280 PNG。未查询账户账单，费用/额度以服务方记录为准。

## 当前项目状态与软件检查

当前代码已包含上一轮问题的修复：

- 非用户授权的解锁会被拒绝。
- 单图、批量和编辑聊天工具在生成前调用准入校验。
- 编译器拒绝已识别的锁定冲突；临时 scene 标签覆盖同类别未锁定长期默认。
- 成功关联图片后清除已消费且未被修改的 scene 标签，保留长期默认。
- 面板改称“标签编译预览”，不再将空 request 的预览冒称完整发送 Prompt。

| 本轮检查 | 结果 | 原始证据 |
|---|---|---|
| TypeScript `tsc --noEmit` | 通过，退出 0 | 本轮命令执行记录 |
| 完整 Vitest | 73 文件、1024 通过、0 失败、0 pending | [完整 JSON](../artifacts/modelscope-20261111/unit-tests.json) |
| 额外核心行为核验 | 5/5 通过 | [核验结果](../artifacts/modelscope-20261111/core-checks.json) |
| 现有 bundle 标识/资源核查 | 通过 | `node scripts/check-bundle.mjs` 本轮退出 0 |
| 图片格式、解码与 SHA-256 | 4/4 通过 | [结果汇总](../artifacts/modelscope-20261111/summary.json) |

五项核心核验为 Agent 解锁拒绝、用户授权解锁成功、锁定冲突阻止编译、未编译 Prompt 拒绝、标签变更后旧 Prompt 拒绝。完整测试含已注册聊天生成工具的准入回归；不要把额外服务级检查写成 GUI 操作结果。

首次 Vitest 启动受 Windows 沙箱子进程管道限制（spawn EPERM），扩大权限执行同一命令后通过。测试脚本首次自检复用旧状态，未触发 stale 断言；已改为每次使用唯一自检会话并复核。该次在 API 调用之前停止，没有生成请求。四轮 API 运行最终退出 0。

本轮未重新执行完整打包；bundle 核查针对工作区已有构建产物，不证明当前 GUI 已加载该版本。

## 四轮结果

长期标签：水彩与低饱和暖色锁定；柔和日光、无文字作为长期未锁定默认。主体和位置使用 scene 标签；第 3 轮增加一次性的月夜 lighting 标签。

| 轮次 | 任务 | revision / tagVersion | 状态 | 提交到下载耗时 | 原图与日志 |
|---|---|---|---|---|---|
| 1 | 狐狸站在森林入口，建立风格 | 1 / 6 | SUCCEED | 12.176 秒 | [原图](../artifacts/modelscope-20261111/round-1-fox.png) · [记录](../artifacts/modelscope-20261111/round-1.json) |
| 2 | 换成河边的猫头鹰，不出现狐狸 | 2 / 9 | SUCCEED | 22.385 秒 | [原图](../artifacts/modelscope-20261111/round-2-owl-river.png) · [记录](../artifacts/modelscope-20261111/round-2.json) |
| 3 | 猫头鹰停在树枝上，仅本张改为月夜 | 3 / 13 | SUCCEED | 22.267 秒 | [原图](../artifacts/modelscope-20261111/round-3-owl-moonlight.png) · [记录](../artifacts/modelscope-20261111/round-3.json) |
| 4 | 换成蘑菇旁兔子，恢复最初日间光线 | 4 / 16 | SUCCEED | 11.865 秒 | [原图](../artifacts/modelscope-20261111/round-4-rabbit-restored.png) · [记录](../artifacts/modelscope-20261111/round-4.json) |

四次耗时合计 68.693 秒，平均 17.173 秒。此耗时包含 API 提交、5 秒间隔轮询及下载，是脚本观察到的墙钟时间，不是服务端精确推理时间，也不包含用户操作时间。真实 API 运行约为北京时间 10:51:35–10:52:44。

![四轮真实模型结果](../artifacts/modelscope-20261111/four-round-comparison.png)

## Prompt 与状态核对

- 四轮实际发送 Prompt 均包含锁定的水彩和低饱和暖色，4/4 保留这对约束；这只证明文本保留。
- 第 3 轮实际 Prompt 含 `moonlit night lighting, not daylight`，不含长期默认的 `soft diffused daylight`，临时覆盖生效。
- 第 3 轮快照仍保存柔和日光默认，但其 id 不在本次有效 tagIds 中；这说明覆盖未破坏长期默认。
- 第 4 轮重新包含柔和日光，不含月夜标签。
- 四轮成功后均只剩四个长期标签，scene 清理 4/4。
- 未发现上一轮主体/位置作为肯定要求残留。第 2 轮的 `no fox` 和第 4 轮的 `no owl` 是刻意排除要求，不算旧主体残留。
- revision 1–4 均保存完整快照并关联本地图片 SHA-256；四张图片的实际字节与记录哈希一致。

完整实际 Prompt 分别保存在 [T1](../artifacts/modelscope-20261111/round-1-prompt.txt)、[T2](../artifacts/modelscope-20261111/round-2-prompt.txt)、[T3](../artifacts/modelscope-20261111/round-3-prompt.txt)、[T4](../artifacts/modelscope-20261111/round-4-prompt.txt)。[最终会话快照](../artifacts/modelscope-20261111/session-snapshot.json)可复核历史与当前状态。

## 图片检查与局限

以下为助手逐张观察，不是独立评审盲评，也没有给出伪造的用户评分：

1. 狐狸图：主体、森林入口与木门可见，暖调、水彩晕染和纸张纹理明显。
2. 河边猫头鹰图：主体和河流可见，未见狐狸；水彩与低饱和土色延续。
3. 月夜猫头鹰图：树枝、月亮和暗部明确，日间光线已变化；水彩纹理保留，整体更暗且略偏灰绿。暖色要求的符合程度仍有主观空间。
4. 兔子图：兔子和蘑菇可见，恢复明亮柔和日光；水彩和暖调延续，未见猫头鹰。四张均未观察到明显文字。

**值得汇报的反例：第 2 张猫头鹰有明显耳羽，第 3 张头型更圆、耳羽不明显，羽纹也不同。** 当前测试没有参考图或身份专用约束，文字标签维持了大体画风，未保证同一只动物的身份。若向用户承诺“同一角色”，需单独定义和验证；本次四轮任务只评价系列风格及主体类别，不把角色一致性算成已通过。

构图也存在差异：狐狸有完整森林环境，兔子接近白底留白。没有设置共同构图标签，因此不能宣称布局完全一致。

本次只有单系列、每轮一个样本、无固定 seed、无普通聊天基线；部分中文请求再次重述了风格。因此图片表现不能单独归因于持久标签，更不能推出优于聊天或降低用户负担。

## ModelScope 接入现状

ModelScope 的本次异步协议可用：`POST /v1/images/generations` 返回 task_id，再轮询 `GET /v1/tasks/{task_id}`，从 output_images 下载图片。

**工作区当前通用 OpenAI-compatible 适配器尚未实现这套异步轮询。** [生成调用](../src/openai-compatible.ts#L42-L57)发送普通鉴权/JSON 头；[响应解析](../src/openai-compatible.ts#L260-L277)预期直接返回图片数组，不处理 task_id。仅填写 base URL/model/token，不能据此认为聊天插件已经支持本次异步 API。本轮脚本是独立桥接，未更改产品适配器。

下一项实现优先级是将异步提交、取消/超时、失败反馈与安全下载接入插件 provider，再从实际 GUI 跑一轮聊天、标签更新、生成、图库和版本徽标。之后才适合让参与者用它完成预测试。

## 中期可以直接使用的表述

> 我们在当前源码上重新执行了 1024 项自动化测试，并使用 Qwen-Image-2.1-Turbo 完成四轮真实图像技术验证。结果记录显示，预设标签经编译后能够保留长期风格要求、实现一次性光线覆盖，并在下一轮恢复默认；图片呈现了相应主体与光线变化。现阶段验证的是核心服务与真实图像 API 的可行性，GUI 集成、自动意图提取和用户收益仍需进一步测试。

## 交付与复现

- [四图汇报素材](../artifacts/modelscope-20261111/four-round-comparison.png)
- [简明结果 CSV](../artifacts/modelscope-20261111/results.csv)
- [机器可读汇总](../artifacts/modelscope-20261111/summary.json)
- [真实调用脚本](../scripts/modelscope-smoke.mjs)：从进程环境 MODELSCOPE_API_KEY 读取令牌，脚本文件不含令牌；已完成轮次校验原图哈希后跳过；未完成且有 task_id 时继续轮询，模糊提交状态不自动重发。
- [汇总及图片校验脚本](../scripts/summarize-modelscope-smoke.py)：不发网络请求，根据本轮记录生成 CSV、汇总与四图拼版。

本轮生成脚本中的 5 秒间隔是任务状态轮询，不是重新生成；所有生成记录保留 task_id，未将鉴权令牌、请求头或临时下载地址写入结果文件。
