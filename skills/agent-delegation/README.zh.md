<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/agent-delegation.svg" width="96" height="96" alt="agent-delegation"></a>
</p>

<h1 align="center">agent-delegation</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

在 [Herdr](references/herdr.md) 或 [Tern](references/tern.md) 中向交互式编码代理分派任务，从代理会话文件读取回复。可选配合 [`pi-wake`](https://github.com/norepfy/pi-wake/blob/main/README.zh.md) 使用，让 Pi 在后台任务结束后自动续跑。

## 权限与安全

> **警告：** 在 Herdr 中，委派启动的 `claude`、`agy`、`codex` 默认附带免确认参数（`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`）。

- 直接说「让 Claude 审核这次改动」或指定模型。未指定时默认使用当前 Harness，调用方可选择模型或沿用原生默认值。
- 在 Herdr 中，只有根会话能根据用户的明确请求授权其他 Harness：先用 `grant --kind claude` 登记再委派 Pi，或首次直接委派 Claude 时传 `--user-requested`。授权覆盖整条委派链，唤醒和 `ask` 后仍有效，直至撤销；不跨根会话。
- **升级注意：** 不再读取项目或全局的 `agent-delegation.json`。旧文件不再授权，也不再限制模型。模型和用途要求由代理遵守，脚本不强制执行模型白名单或费用上限。
- 限定在当前工作区（Herdr 的 `parent.workspace_id`）。勿注入编辑器、代点确认或重发状态不明任务，请在同一父会话与目录查 `pending`。
- Herdr 专用标签页随代理进程退出而关闭，不退回交互式 shell。Pi 按条读取当前任务的原生记录（单条上限 16 MiB，回复正文上限 8 MiB），不限制整轮累计大小。
- 有草稿（`draft_present`）的 Pi 标签页保留至草稿清空。

## 快速开始

安装：`npx pibuff --skill agent-delegation`（`.agents/skills/` 或 `~/.agents/skills/`）。在目标项目中运行：

```sh
DELEGATE=".agents/skills/agent-delegation/scripts/delegate" # 或 "$HOME/.agents/skills/agent-delegation/scripts/delegate"
"$DELEGATE" run --async --label "audit" --task "Review src/auth.ts for edge cases."
```

| 后端 | 调用方与目标 |
| --- | --- |
| Herdr | Pi、Claude Code、Codex、OpenCode、agy |
| Tern | Pi → Pi（Linux、Tern 0.9.36、Pi 1.11.0） |

## 非阻塞工作流与 `pi-wake`

非阻塞让出（yield）工作流仅适用于**用户主会话**；派发方退出或通知丢失后，仍可凭回执用 `pending` / `collect --async` 找回结果，无需重派。一次性受委派工作者不要照搬让出：有依赖时结束回合可能直接关闭（即使 `wake: true`），应先用有界同步或 `collect` 收齐，收不齐时明确报告未完成。

- **`pi-wake` 可选**（[安装说明](https://github.com/norepfy/pi-wake/blob/main/README.zh.md)）。Pi 无 `pi-wake` 时仍支持异步派发、自动清理、查收与 `ask`，仅缺无人输入时的主动续跑。
- **等待方式**（避免 `sleep` 或轮询）：
  - **已启用 `pi-wake` 的 Pi：** 直接等事件，不使用 `delegate wait`。
  - **原生支持后台完成自动续跑的宿主：** 将 `wait RECEIPT...` 放在**宿主后台任务**中执行（勿在前台），提示后仍需 `collect --async` 核实。仅凭后台 PID 不代表能自动续跑；若后台 `wait` 被宿主打断且回执仍为 `submitted`，重新后台 `wait` 即可，不要重派。
  - **无自动续跑能力的宿主：** 派发时说明限制和查收方式。
- 收到 `submitted`、通知或 `wait` 退出均不代表完成，依赖步骤须等 `collect --async` 核实后再执行。
- **本次 Herdr 直连实测：** `Pi + pi-wake`、Claude Code、`agy` 和 Codex CLI `0.178.0`（GPT-6.3 Astra）均在无新输入时自动继续；Codex 在 365 秒运行中约 2 秒答出插问，随后无人再输入完成了修复与原会话复审。Codex 用的是活跃回合内的 Code Mode 可中断等待，并非后台进程退出唤醒已结束的回合（单独 `exec_command` 本地模型实测未唤醒）。不推断其他版本、模型或工具；受委派会话可能不同。

**Herdr 原生委派失败。** 确认拒绝时返回 `status: "failed"`（退出码 1）、`kind`、`reason`、`phase`、`cleanup`，能确定时附带额度池 `quota` 和 ISO 重置时间 `resetAt`。原因包括额度用尽 `quota_exhausted`、限流 `rate_limited`、余额不足 `insufficient_balance`、认证失败 `auth_failed`、服务不可用 `service_unavailable`。单独的 429 不代表额度用尽。结果无法核实时仍为 `unconfirmed`，不要重发。

- `preflight`：本机默认配置下，agy 查询对应模型池，Codex 查询 ChatGPT 套餐和可用点数。确认拒绝时不开 Tab，不消耗原 `ask` 回执。每次实时查询，不跨任务缓存；账号、额度池不明或查询超时则照常派发。
- `turn`：agy 核对当轮输入与独立进程日志；Codex、Claude、OpenCode 读取原生终态错误。技能不重试、不换模型。失败时若用户访问过、指定保留、仍在工作或无法安全关闭，则保留 Tab。唤醒只含元数据，详情通过回执查收。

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

- `"$DELEGATE" --help` — 查看用法。用 `run` 或 `batch` 的 `--model ID` 选模；Pi 须使用 `pi --no-extensions --list-models` 中的完整 `provider/id`。
- `"$DELEGATE" run [--label TITLE] --task TEXT` — 派发单个任务（默认有界同步；`--async` 确认提交即返回；亦支持 `--keep`、`--thinking`）。
- `"$DELEGATE" batch [--label TITLE] TASK ...` — 并行派发多个任务（`--async`）。
- `"$DELEGATE" steer RECEIPT --task "补充要求"` — 给**运行中的 Pi** 追加指令，不新建回执。返回 `queued` 不等于已执行，仍用原回执查收最终回复。每次派发最多追加 64 次；有草稿、待处理消息或用户接管时拒绝。已结束则先查收再 `ask`，不要直接向窗格输入。
- `"$DELEGATE" status` — 只读查看当前父会话、目录和工作区的待查收或保留任务。区分任务状态、回收结果（`cleanup`）和当前窗格（`resource`）；`gone` 表示已不在该工作区。不会查收、重发或关闭任务。
- `"$DELEGATE" pending` — 核查状态不明或待查收的任务。
- `"$DELEGATE" collect [--async] RECEIPT... [--keep]` — 查收回复；`--async` 立即查收已完成项，未完成项返回 `submitted` 不消费。查收保留 `--keep` 的 Pi 会话时仍需传 `--keep`。
- `"$DELEGATE" wait RECEIPT...` — *（仅用于宿主后台任务）* 等待全部回执结算，不消费、不受原前台预算影响；提示后仍需 `collect --async` 核实。
- `"$DELEGATE" ask [--async] RECEIPT --task TEXT` — 追问自动回收的 Pi、Claude 或 agy 会话（24 小时内），也可追问驻留的 Pi。
- `"$DELEGATE" cancel RECEIPT` — 取消单个运行中的任务并关闭其窗格（包括 `--keep`）。成功返回 `cancelled`，从 `pending` 移除且不再唤醒；不回滚已做的修改，也不递归取消下游委派。任务已完成时请用 `collect` 查收。Pi 有草稿或排队输入时拒绝取消；Herdr 中的非 Pi 客户端无法核实草稿，切到过该窗格就拒绝取消。
- `"$DELEGATE" close RECEIPT` — 关闭驻留的 Pi 会话。
- `"$DELEGATE" grant --kind NAME` — 预登记用户授权，不启动模型（仅 Herdr 根会话）。
- `"$DELEGATE" revoke --kind NAME` — 对整条委派链撤销该授权，不中断已提交的任务（仅 Herdr 根会话）。

</details>

<details>
<summary>续接与宿主差异</summary>

**续接原会话**
- Herdr 支持 Pi、Claude 和 agy，Tern 支持 Pi。无需再填 Harness、模型或会话 ID。每轮返回新回执，下一轮用新回执；独立复审用 `run`。
- Claude 和 agy 仅支持自动回收的会话，不支持通过 `ask` 追问 `--keep` 窗口。续接会复查当前授权，并沿用记录中的模型。回执已用、会话被接手或无法核实时不会改派。送达不明时不要重发。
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
- `python3 tests/skills/agent-delegation/natural_review.py --help`（自然验收夹具；须另审原生记录与回收）

</details>
