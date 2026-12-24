# agent-delegation

[简体中文](README.zh.md)

Delegate tasks to interactive coding agents in [Herdr](references/herdr.md) or [Tern](references/tern.md).

Run `scripts/delegate --help` in the target project. The launcher detects the backend from the calling pane and uses interactive tabs, native session records, and parent-scoped receipts.

| Backend | Supported callers and targets |
| --- | --- |
| Herdr | Pi, Claude Code, Codex, OpenCode, agy |
| Tern | Pi → Pi (tested on Linux, Tern 0.9.36 and Pi 1.11.0) |

Policy files live at `.agents/agent-delegation.json` (see [configure.md](references/configure.md)).

Replies come from the agent's own session file, so closing the tab never loses the result. With [`pi-wake`](../../packages/pi-wake/README.md) enabled, background tasks notify Pi when done.

For Pi, use `ask RECEIPT --task TEXT` from the same parent and directory with the latest receipt. For 24 hours after automatic cleanup, this reopens the original session, not its running processes. The deadline does not affect uncollected replies. Use `collect` before following up on or closing an asynchronous turn. A nonzero `pendingChildren` means the child still has results to collect: ask it to finish, in the original dispatch directory rather than reassigning the work.

Continuation checks the transcript and visible terminal ownership. Tern can only detect another launch that includes the session path or ID in its block command. Don't continue a session concurrently after manually resuming it in another terminal, an existing shell, or Pi itself. Collect outstanding replies and finish kept sessions before upgrading.

One-shot Claude sessions disable background commands and background subagents. Shell commands stop at timeout instead of keeping the tab open. Set a suitable timeout for long commands, or use `--keep` to retain the session and leave Claude’s background settings unchanged. Delegation itself still supports `--async`.

```mermaid
flowchart LR
  A["Assign task"] --> B["Open new tab"]
  B --> C["Read reply from session file"]
  C --> D{"Pending work, Pi draft or --keep?"}
  D -- "No" --> E["Auto-close tab"]
  D -- "Yes" --> F["Keep tab open"]
  E --> G["Return reply"]
  F --> G
```

## Verification

- `python3 tests/skills/agent-delegation/check_tern_delegation.py` (local model fixture)
- `python3 tests/skills/agent-delegation/check_herdr_goal.py` (requires configured Herdr clients)
