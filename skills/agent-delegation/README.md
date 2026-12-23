# agent-delegation

[简体中文](README.zh.md)

Delegate tasks to interactive coding agents in [Herdr](references/herdr.md) or [Tern](references/tern.md).

Run `scripts/delegate --help` in the target project. The launcher detects the backend from the calling pane and uses interactive tabs, native session records, and parent-scoped receipts.

| Backend | Supported callers and targets |
| --- | --- |
| Herdr | Pi, Claude Code, Codex, OpenCode, agy |
| Tern | Pi → Pi (tested on Linux, Tern 0.9.36 and Pi 1.11.0) |

Policy files live at `.agents/agent-delegation.json` (see [configure.md](references/configure.md)).

## Verification

- `python3 tests/skills/agent-delegation/check_tern_delegation.py` (local model fixture)
- `python3 tests/skills/agent-delegation/check_herdr_goal.py` (requires configured Herdr clients)
