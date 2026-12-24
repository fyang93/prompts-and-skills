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

在原父会话、原工作目录中用最新回执执行 `ask RECEIPT --task TEXT`，可在自动回收后 24 小时内续接原 Pi 会话。恢复的是上下文，不是运行中的进程。续接期限不影响未查收的回复。异步回复须先 `collect`，再追问或关闭。`pendingChildren` 非零表示子 Pi 还有下游结果待收，可让它回到派发目录继续查收，无需重派。

续接会核对会话记录和当前终端可见的占用信息。Tern 只能识别启动命令中含原会话路径或 ID 的占用；在其他终端、已有 Shell 或 Pi 内手动恢复后，请勿同时委派续接。升级前请先收齐旧版待办并结束驻留会话。

默认的一次性 Claude 会话禁用后台命令和后台子代理。Shell 命令超时就停止，不再转入后台占用标签页。长命令请设置足够的超时时间；需要后台工作时，用 `--keep` 保留会话和 Claude 原有设置。委派本身仍支持 `--async`。

```mermaid
flowchart LR
  A["派发任务"] --> B["打开新 Tab"]
  B --> C["从会话文件读回复"]
  C --> D{"有未完成的后台任务、Pi 草稿或 --keep?"}
  D -- "没有" --> E["自动关闭"]
  D -- "有" --> F["保留 Tab"]
  E --> G["返回结果"]
  F --> G
```

## 验证

- `python3 tests/skills/agent-delegation/check_tern_delegation.py`（本地模型 fixture）
- `python3 tests/skills/agent-delegation/check_herdr_goal.py`（需要已配置的 Herdr 客户端）
