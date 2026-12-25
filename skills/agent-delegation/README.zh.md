<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/agent-delegation.svg" width="96" height="96" alt="agent-delegation"></a>
</p>

<h1 align="center">agent-delegation</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

在 [Herdr](references/herdr.md) 或 [Tern](references/tern.md) 中向交互式编码代理分派任务，从代理会话文件读取回复。配合 [`pi-wake`](https://github.com/norepfy/pi-wake) 可接收后台通知。

## 权限与安全

> **警告：** 在 Herdr 中，委派启动的 `claude`、`agy`、`codex` 默认附带免确认参数（`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`）。

- 策略：`.agents/agent-delegation.json`（[configure.md](references/configure.md)），项目覆盖全局。
- 在 Herdr 中，配置中的 harness（含 `"claude": {}`）即预授权。用户明确要求 Claude 审核时，根会话可先执行 `grant --kind claude` 再委派 Pi，也可在首次直接调用 Claude 时传 `--user-requested`。
- 根会话和全部子会话共享会话授权，唤醒和 `ask` 后仍有效，直至撤销。用途限制由模型遵守，脚本不隔离任务。每次派发仍检查当前目录的模型白名单。
- 限定在当前工作区（Herdr 的 `parent.workspace_id`）。勿注入编辑器、代点确认或重发状态不明任务，请在同一父会话与目录查 `pending`。
- 有草稿（`draft_present`）的 Pi 标签页保留至草稿清空。

## 快速开始

安装：`npx pibuff --skill agent-delegation`（`.agents/skills/` 或 `~/.agents/skills/`）。在目标项目中运行：

```sh
DELEGATE=".agents/skills/agent-delegation/scripts/delegate" # 或 "$HOME/.agents/skills/agent-delegation/scripts/delegate"
"$DELEGATE" config
"$DELEGATE" run --label "audit" --task "Review src/auth.ts for edge cases."
```

| 后端 | 调用方与目标 |
| --- | --- |
| Herdr | Pi、Claude Code、Codex、OpenCode、agy |
| Tern | Pi → Pi（Linux、Tern 0.9.36、Pi 1.11.0） |

<details>
<summary>工作流程</summary>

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

</details>

<details>
<summary>常用命令</summary>

涉及回执的命令须在同一父窗格与工作目录中执行：

- `"$DELEGATE" --help` — 查看参数与当前策略摘要。
- `"$DELEGATE" config` — 查看当前生效策略。
- `"$DELEGATE" run [--label TITLE] --task TEXT` — 派发单个任务（支持 `--async`、`--keep`、`--thinking`）。
- `"$DELEGATE" batch [--label TITLE] TASK ...` — 并行派发多个任务。
- `"$DELEGATE" pending` — 核查状态不明或待查收的任务。
- `"$DELEGATE" collect RECEIPT... [--keep]` — 查收异步或超时任务的回复。
- `"$DELEGATE" ask RECEIPT --task TEXT` — 追问自动回收的 Pi、Claude 或 agy 会话（24 小时内），也可追问驻留的 Pi。
- `"$DELEGATE" close RECEIPT` — 关闭驻留的 Pi 会话。
- `"$DELEGATE" grant --kind NAME` — 预登记用户授权，不启动模型（仅 Herdr 根会话）。
- `"$DELEGATE" revoke --kind NAME` — 对整条委派链撤销该授权，包括配置授权，不中断已提交的任务（仅 Herdr 根会话）。

</details>

<details>
<summary>续接与宿主差异</summary>

**续接原会话**
- Herdr 支持 Pi、Claude 和 agy，Tern 支持 Pi。无需再填 Harness、模型或会话 ID。每轮返回新回执，下一轮用新回执；独立复审用 `run`。
- Claude 和 agy 仅支持自动回收的会话，不支持通过 `ask` 追问 `--keep` 窗口。续接会用记录中的完整模型 ID 复查授权和模型限制，白名单请勿填别名。回执已用、会话被接手或无法核实时不会改派。送达不明时不要重发。
- 在原父会话、原工作目录中使用最新回执执行 `"$DELEGATE" ask RECEIPT --task TEXT`。自动回收后 24 小时内可重新打开原会话上下文——恢复的是上下文，不是运行中的进程。该期限不影响未查收的回复。
- 异步回复须先执行 `"$DELEGATE" collect`，再追问或关闭。
- `pendingChildren` 非零表示子 Pi 还有下游结果待收，可让它回到原派发目录继续查收，无需重派任务。
- 续接会核对会话记录和当前终端可见的占用信息。Tern 只能识别启动命令中包含原会话路径或 ID 的占用；在其他终端、已有 Shell 或 Pi 内手动恢复后，请勿同时委派续接。
- 升级前请先收齐未查收的回复，并结束驻留会话。

**Claude 一次性会话**
- 默认禁用后台命令和后台子代理。Shell 命令超时即停止，不会转入后台占用标签页。
- 长命令请设置足够的超时时间；需要保留后台能力时，使用 `--keep` 保留会话及 Claude 原有设置。委派本身仍支持 `--async`。

</details>

<details>
<summary>验证</summary>

- `python3 tests/skills/agent-delegation/check_tern_delegation.py`（本地模型 fixture）
- `python3 tests/skills/agent-delegation/check_herdr_goal.py`（需要已配置的 Herdr 客户端）

</details>
