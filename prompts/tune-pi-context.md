---
description: "Configure Pi global context limits and codemode"
argument-hint: "[models... | config]"
---

配置 pi 的全局上下文/压缩设置（`~/.pi/agent/settings.json`，若需覆盖 `contextWindow` 则同时修改 `~/.pi/agent/models.json`）。**在我确认前，不要编辑或创建任何文件。**

参数：${@:-未指定}

若参数已包含具体配置（如 JSON 片段、键值对或数值），则跳过相关调研与默认推荐，直接读取现有文件、生成精确 diff 并等待确认（仅提示明显冲突，不改写）。未指定部分按以下流程处理：

1. **询问：** 若未指定目标模型，从对话历史列出常用模型供我选择，并说明默认更新全局配置。
2. **调研与检查：** 读取现有 `settings.json` 和 `models.json`。逐个模型核实最新数据（勿猜测；无法联网时明确说明）：
  - **官方计费悬崖**（如超过 200k/272k 后翻倍）—— *硬性限制*
  - **MRCR v2**（长上下文是否明显衰减）—— *软性参考*
3. **提议：**
  - 为每个模型建议 `contextWindow`（卡在计费悬崖或衰减拐点；无悬崖也建议控制在 300k–500k）。`compaction.reserveTokens`（`16384`）和 `compaction.keepRecentTokens`（`20000`）默认不变，按需调大（各模型取值不同时用 `compaction.modelOverrides["<provider>/<modelId>"]`）。
  - 检查 `maxTokens` 是否适配 `contextWindow`。
  - 确保 `settings.json` 包含全局 codemode：`defaultTools: ["+codemode"]`（或末尾追加）及 `codemode.mode: "only"`（已有则跳过）。
  - 用表格展示（`模型 | 计费悬崖 | MRCR v2 | contextWindow | 触发点`）及精确 JSON diff，等待确认。
4. **应用：** 确认后合并写入（保留无关字段，确保 JSON 有效）。提醒运行 `/reload` 或重启 pi，并简述 `codemode.mode: "only"` 对交互/流式工具、图片/多模态返回、`tool_call` 钩子及较弱模型脚本调用的潜在影响。
