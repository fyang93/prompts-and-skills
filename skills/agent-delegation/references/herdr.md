# Herdr

For operations outside the shortcut or troubleshooting, consult `herdr --skill` or `herdr COMMAND --help`. Check the current session binding with `herdr pane current --current`.

Only the root registers the user's explicit request. On `root_grant_required`, report the missing harness up the chain. If already requested, the root can `grant --kind NAME` then `ask RECEIPT --task TEXT` to continue. A revoked grant needs fresh authorization. `delegation_root_unknown` means the child's session has no verified root (e.g. a pre-upgrade marker); repeating user consent cannot repair it.

Always stay in the caller's current workspace (`parent.workspace_id` from `herdr pane current --current`); never create or close tabs in another workspace. Preserve focus and drafts: `agent prompt` sends text and Enter. Never inject into a user's editor, approve dialogs or retry uncertain delivery. Check `scripts/delegate pending` from the same parent and directory. Delegated `claude`, `agy`, and `codex` runs start with their non-prompting permission bypass flags (`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`). For Pi, tabs with drafts stay open (`draft_present`).
