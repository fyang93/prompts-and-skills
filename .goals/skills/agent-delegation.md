# Agent Delegation

只封装常用委派操作，节省 Token，不替代 Herdr、Tern 或 Harness 的原生能力。子会话在独立 Tab 中可见、可交互，用户随时可以接手。跨 Harness 须经用户明确授权。

以下行为由代码保证，不依赖提示词或用户手动操作：

1. **不干扰输入**：派发和追问不抢焦点、不移动光标，不混入、覆盖或提交任一端的用户草稿。
2. **可靠交付结果**：默认同步返回完整原文；显式异步或等待中断时，发起方凭回执 `collect` 查收，关闭 Tab 不影响取回结果。以 Harness 原生记录（如 Pi 的 JSONL）核对任务、会话和轮次，不从终端画面提取答案。无法核实时说明原因，不猜测、不重发。
3. **自动关闭 Tab**：任务成功、失败或取消后，自动清理本次创建的子进程、窗格和 Tab，不依赖查收结果。用户要求驻留、已接手、有草稿或归属不明时，保留会话并说明原因。

验收：`python3 tests/skills/agent-delegation/check_herdr_goal.py` 和 `python3 tests/skills/agent-delegation/check_tern_delegation.py` 均须在真实终端中通过，验证输入不受干扰、回复不串线、清理无残留或误关。跳过或无法核实不算通过。
