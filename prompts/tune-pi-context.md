---
description: "根据计费悬崖和 MRCR v2 配置 pi 的全局上下文上限与 codemode"
argument-hint: "[models...]"
---

配置 pi 的全局上下文/压缩设置（`~/.pi/agent/settings.json`，若需覆盖 `contextWindow` 则同时修改 `~/.pi/agent/models.json`）。**在我确认之前，不要编辑或创建任何文件。**

1. **询问：** 目标模型：${@:-未指定}。如果未指定，先根据我们的对话历史分析我常用的模型，简要列出作为候选，并询问我需要指定哪些目标模型。同时说明：除非我另行指定，否则默认更新全局配置。
2. **调研与检查：** 读取现有的 `settings.json` 和 `models.json`（此时不要创建它们）。针对每个模型核实最新数据（不要凭空猜测；如果无法联网，请明确说明）：
   - **官方计费悬崖**（例如超过 200k/272k 后价格翻倍）—— *硬性限制*
   - **MRCR v2**（长上下文是否明显衰减？）—— *软性参考*
3. **提议：**
   - 针对每个模型，建议 `contextWindow`（卡在计费悬崖或衰减拐点；即使没有悬崖，上限也建议控制在 300k–500k）。`compaction.reserveTokens`（默认 `16384`）和 `compaction.keepRecentTokens`（默认 `20000`）默认保持不变，按需再调大（仅在各模型取值不同时使用 `compaction.modelOverrides["<provider>/<modelId>"]`）。
   - 如有必要，确认 `maxTokens` 是否适配所选的 `contextWindow`。
   - 确保 `settings.json` 中已配置全局 codemode（缺失或不同时在 diff 中补齐/修改，已配置则跳过）：`defaultTools: ["+codemode"]`（或在现有列表末尾追加 `+codemode`）和 `codemode.mode: "only"`。
   - 用简洁的表格展示（`模型 | 计费悬崖 | MRCR v2 | contextWindow | 触发点`）以及 `settings.json` / `models.json` 的精确 JSON diff，然后等待我确认。
4. **应用：** 在我确认后，安全合并字段（保留无关设置，确保 JSON 有效）。提醒我运行 `/reload` 或重启 pi，并顺带说明 `codemode.mode: "only"` 可能影响交互/流式工具、图片/多模态返回、按工具名拦截的 `tool_call` 钩子，或较弱模型在脚本中调用工具的表现。
