# agent-delegation

只封装常用委派操作、节省 token，不替代 Herdr、Tern 或 Harness 原生能力。子会话在独立 Tab 中可见、可交互，用户随时可以接手；跨 Harness 须经用户明确授权。

## 约束（由代码保证）

- **不干扰输入**：派发和追问不抢焦点、不移动光标，不混入或提交任一端的用户草稿。
- **可靠交付**：默认同步返回原文；异步或中断时凭回执 `collect` 查收，关闭 Tab 不影响取回。以原生记录核对任务和轮次，不从终端画面抠答案；无法核实时说明原因，不猜测、不重发。
- **自动清理**：任务结束后自动清理本次创建的子进程、窗格和 Tab。用户要求驻留、已接手、有草稿或归属不明时保留并说明原因。

## 验证

- `python3 tests/skills/agent-delegation/check_herdr_goal.py` 与 `python3 tests/skills/agent-delegation/check_tern_delegation.py` 均须在真实终端通过；跳过或无法核实不算通过。
