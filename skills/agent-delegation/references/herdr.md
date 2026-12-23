# Herdr

For operations outside the shortcut or troubleshooting, consult `herdr --skill` or `herdr COMMAND --help`. Check the current session binding with `herdr pane current --current`.

Harnesses configured in `agent-delegation.json` are pre-authorized for cross-harness dispatch from non-delegated sessions. Unconfigured harnesses require the user's explicit request (`--user-requested`), not a delegated prompt or model setting. Always stay in the caller's current workspace (`parent.workspace_id` from `herdr pane current --current`); never create or close tabs in another workspace. Preserve focus and drafts: `agent prompt` sends text and Enter. Never inject into a user's editor, approve dialogs or retry uncertain delivery. Check `scripts/delegate pending` from the same parent and directory. Leave tabs with drafts or user activity to the user.
