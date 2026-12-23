# agent-delegation

[English](README.md)

在 [Herdr](references/herdr.md) 或 [Tern](references/tern.md) 中向交互式编码代理分派任务。

在目标项目中运行 `scripts/delegate --help`。启动器会根据当前窗格自动选择后端，使用交互式标签页、原生会话记录以及绑定到父会话的回执。

| 后端 | 支持的调用方与目标 |
| --- | --- |
| Herdr | Pi、Claude Code、Codex、OpenCode、agy |
| Tern | Pi → Pi（已在 Linux、Tern 0.9.36 和 Pi 1.11.0 上验证） |

策略文件位于 `.agents/agent-delegation.json`（见 [configure.md](references/configure.md)）。

回复从代理自己的会话文件读取，关掉 Tab 也不会丢结果；启用 [`pi-wake`](../../packages/pi-wake/README.zh.md) 后，后台任务做完会自动通知 Pi。

```mermaid
flowchart LR
  A["派发任务"] --> B["打开新 Tab"]
  B --> C["从会话文件读回复"]
  C --> D{"看过或有草稿?"}
  D -- "没有" --> E["自动关闭"]
  D -- "有 / --keep" --> F["保留 Tab"]
  E --> G["返回结果"]
  F --> G
```

## 验证

- `python3 tests/skills/agent-delegation/check_tern_delegation.py`（本地模型 fixture）
- `python3 tests/skills/agent-delegation/check_herdr_goal.py`（需要已配置的 Herdr 客户端）
