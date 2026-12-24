# agent-delegation

在不替代 Herdr、Tern 或 Harness 原生能力的前提下，低 token 地把子任务委派给独立 Tab 中可见、可交互的子会话（用户随时可接手）。

## 约束

- **配置即授权，未配置需会话级授权**：在项目或全局 `agent-delegation.json` 的 `harnesses` 中显式配置的 Harness，对非委派主会话直接免重复确认（仍可用 `delegate revoke --kind <name>` 在当前会话内临时撤销）。未配置的 Harness 跨调用须经用户明确授权，由主会话模型通过 `--user-requested` 确认（不做正则匹配、不扫描历史聊天记录）；同一会话内授权一次后持续有效，直至撤销。委派子会话不得自行跨 Harness 授权。
- **自主选模与思考强度**：调用方模型可自行选模，配置白名单后不得越界。Pi 委派时可按任务选择 thinking level，未指定则沿用 Pi 默认值。
- **项目优先、全局兜底**：项目配置与全局配置同时存在时，项目配置优先，全局作为 fallback（项目未配置的 Harness 或模型列表回退至全局配置）。不设 `trustedProjects` 或全局信任审批，项目配置写入后立即生效。
- **配置引导清晰**：通过对话配置时，先说明当前生效状态，区分持久化配置授权/模型白名单与未配置 Harness 的会话级授权，写入前预览目标文件与变更内容，写入后直接复查并给出可用示例。
- **不干扰输入**：派发和追问不抢焦点、不移动光标，不混入或提交任一端的用户草稿。
- **尊重 Workspace**：在 Herdr 中只把子代理派发到调用方当前所在的 workspace，不跨 workspace 创建或清理 Tab/窗格。
- **可靠交付**：基于原生记录同步或异步取回原文（关闭 Tab 不影响查收）；窗格建立后提前输出回执以防前台超时失联；校验通过后先落盘 proof 再做清理，不因状态滞留或清理阻塞丢掉答案；无法核实时说明原因并在客户端仍存活且归属一致时保留 Tab。
- **及时唤醒**：后台或超时转为 `submitted` 的任务结束时（无论成功或失败），若父会话启用了 `pi-wake`（`PI_WAKE_ACTIVE_SESSION === PI_SESSION_ID`）且回执未被前台消费，则向其 inbox 原子写入仅含元数据的通知事件（不干扰输入与草稿）；无监听时如实返回 `wake: false`。
- **有界收敛**：`agent_status` 卡在 `unknown`/`working` 时对 Claude 定期核对 transcript（须同时有合法 `end_turn` 与随后的 `turn_duration`），避免无限续期或无限等待；Herdr 观察调用使用短超时并沿用重试。
- **自动清理**：派发方主动中断前台等待不等于取消已提交的任务。即使派发方已退出，任务结束后也要自动关闭本次创建的子会话、进程、窗格和 Tab，并保留可查收的结果。Pi 通过 `pi-bridge.ts` 检测未发送草稿（`draft_present`）并保留；用户要求驻留（`--keep`）、仍在工作、校验失败待查或归属不明时保留并说明原因。
- **免审批直跑**：启动委派的 `claude`、`agy`、`codex` 时使用对应的跳过权限确认模式（`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`），避免子任务中途卡在审批弹窗。

## 验证

- `python3 tests/skills/agent-delegation/check_herdr_goal.py` 与 `python3 tests/skills/agent-delegation/check_tern_delegation.py` 均须在真实终端通过；跳过或无法核实不算通过。
- 离线单元测试（`node --test tests/skills/agent-delegation/*.test.mts`）须覆盖：`pi-wake` 唤醒/去重/无监听/失败通知、提前输出回执、proof 先落盘与有界清理、`unknown`/`working` 状态下 `turn_duration` 核验与到期超时、`reply_unverified` 保留 Tab、以及 Claude 压缩/`isMeta`/后台任务续跑解析正反例。
- 跨 Harness 授权一次后在当前会话内持续有效；未配白名单时自主选模，配白名单时越界模型被拒；`delegate revoke --kind <name>` 可立即撤销，委派子会话不能自行通过 `--user-requested` 跨 Harness 授权。
- 切换账号后，Pi 展示和派发的白名单均只含当前可用的完整模型 ID，按原顺序默认选第一个；无匹配或显式指定不可用模型时不建 Tab。实际子会话记录应能核实所选模型与思考强度。
- 在子任务运行中主动中断派发方，不手动查收或清理，验证子任务结束后 Tab 和子进程自行退出、其他会话不受影响，再凭回执取回原文。
- 项目配置与全局配置同时存在时，项目配置覆盖对应 Harness 的模型白名单并直接生效（无审批）；项目未配置的 Harness 或未指定 `models` 时回退到全局配置。
