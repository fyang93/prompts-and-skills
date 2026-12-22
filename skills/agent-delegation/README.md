# Agent delegation

Run `scripts/delegate --help` in the project. The launcher selects [Herdr](references/herdr.md) or [Tern](references/tern.md) from the calling pane. Both use interactive tabs, native session records and parent-scoped receipts.

| Backend | Supported callers and targets |
| --- | --- |
| Herdr | Pi, Claude Code, Codex, OpenCode, agy |
| Tern | Pi → Pi (tested on Linux, Tern 0.9.36 and Pi 1.11.0) |

The old launcher path and [policy](references/configure.md) files (`.agents/herdr-delegation.json`) remain valid. No migration or second allowlist is needed.

Integration checks: `python3 tests/skills/agent-delegation/check_tern_delegation.py` (local model fixture) and `python3 tests/skills/agent-delegation/check_herdr_goal.py` (requires configured Herdr clients).
