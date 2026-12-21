# Delegation in Herdr

The validated path is local Linux with Herdr 0.9.5, its official Pi integration and Pi 1.10.0. Other platforms and non-Pi readers are experimental. No subagent extension, build, daemon of our own or agent profiles. The launcher prefers Bun; only if absent does it use Node.js 22.19+. Start with a configured Pi and persistent local sessions. Check `herdr integration status`.

```sh
skill=/absolute/path/to/skills/herdr-delegation
pi --skill "$skill"
# Or call from any local parent in Herdr, from the target project:
hd() { "$skill/scripts/herdr-delegate" "$@"; }
hd --help
hd batch --label 'Parser review' 'Check the parser' --label Coverage 'Review test coverage' -- --tools read --no-mcp
hd run --label 'Fix regression' --task 'Fix the failing case and run the tests' --keep
hd ask "$receipt" --task 'Check the diff'   # use the last live receipt
```

The complete skill directory is portable. To enable discovery by compatible hosts, place it under `.agents/skills/` or a supported skill directory. Do not load two copies. No automatic installation. Delegation is optional; tasks can include writes. Review changes and isolate credentials. The helper is **not a sandbox** and cannot police standalone shell commands or native tools' own settings.

Use a short public `--label` per task (up to 48 characters, no secrets). Put distinguishing words first: narrow sidebars truncate tab titles. Without a label, the tab uses an explicit Pi `--name` or a short generated task name, never task text. The agent row shows the harness (e.g. `pi`).

## Pi jobs

Each new agent gets a separate background tab in the parent's workspace. Existing tabs keep their layout and focus. Follow-ups reuse the same agent. Cleanup targets only the agent's pane, not other panes you add to its tab. Batch tasks share launch options and results follow input order. After `--`, Pi accepts tools, thinking, prompt and selected discovery options; use the wrapper's `--model` for model selection. Keep Herdr integration and persistence enabled. Ordinary Pi tasks go through unchanged. If the first non-whitespace character is `!`, `/` or `-`, the helper adds `Task: ` to keep the input literal.

- Pi tabs close automatically after a turn, including failures and cancellations. Focus and collection do not control cleanup. Only pass `--keep` when the user explicitly wants a live session. Use it at dispatch (including with `--async`); it cannot reopen a closed tab.
- For background work, use `run --async`, `batch --async` or `ask RECEIPT --task TEXT --async`. Collect results with `collect RECEIPT ...` in the original parent pane, session and project. Use `pending` to find receipts after an interruption. Never resubmit uncertain work.
- Only kept tabs support `ask`. A follow-up supersedes the prior receipt. Use `--keep` on follow-ups or live collection to continue a requested stay; otherwise the turn closes. Use `close RECEIPT` to end a kept session.
- A detached observer handles cleanup independently of the dispatcher. Private pointers in `~/.herdr-delegation/` reference native Pi records, not stored copies of prompts or answers. Collection rechecks the answer before delivery. A recovered result is read-only. A cancelled or unverifiable turn is not a successful result.
- The helper targets only the original root pane. It will not close a different session or a new turn. Loss of Herdr, the observer, or verifiable ownership can prevent cleanup. Finish existing jobs with the version that issued their receipts.
- Overlapping helper operations on one Pi pane return `pane_busy`. On Linux the kernel releases the guard when the caller dies. Other platforms are experimental: a crashed process can leave a filesystem socket. Never force-close to clear a busy or unknown state.
- `result_candidate` confirms transport, not correctness. Verify the work. On `unconfirmed` inspect identity, receipt and pane; do not automatically resend, approve dialogs or close uncertain work. A failing batch still returns successful siblings. If cleanup is unconfirmed, the answer and the cleanup status are separate.

## Permissions by conversation

Ask: “Configure allowed delegation models for this project. Show the diff before saving.” The [setup guide](references/configure.md) is loaded only for configuration. `hd config` previews effective settings without calling a model.

- Global: `~/.agents/herdr-delegation.json`
- Project: `<git-root>/.agents/herdr-delegation.json` (current directory outside Git)

```json
{"harnesses":{"pi":{"models":["provider/a","provider/b"]},"codex":{}}}
```

Without a configured harness list, only Pi is enabled by default. For a direct request like “这次请让 Claude 审查”, the **Pi parent** can use `hd run --user-requested --kind claude --task 'Check tests'`. The flag attests to explicit user intent for this run. The helper rechecks the current branch, turn and named harness before dispatch; it does not interpret language. Mentions, quotations and refusals are not permission. If unsure, ask. For a specific model, include `--model ID` after the harness name in the request.

For ongoing access, send `hd permit --kind agy` (optionally followed by `--model ID`) as a standalone Pi message. The parent runs the matching command. Later `hd run --kind agy` uses this permission only in the same parent session, branch and directory. On withdrawal the parent runs `hd revoke --kind agy`; that exact user message also invalidates prior permission on the branch. Configured harness lists take precedence.

Replace example IDs. A project harness list replaces the global list. An omitted model list inherits the global one or permits only the native default. A single allowed ID is selected automatically; multiple IDs require `--model ID`. Old alias maps are not accepted. Project additions require explicit approval tied to the root and file hash. Models, tools and costs outside the helper remain subject to the harness and operating system.

A new Pi directory with unresolved trust runs without trust-gated resources (`--no-approve`); existing Pi trust decisions are left to Pi. Other clients retain their own trust policy. Resolve setup in the client before delegating. The helper does not accept dialogs or bypass tool approvals.

## Experimental targets (opt-in)

Every client runs in an interactive Herdr tab, including for asynchronous tasks. `--async` changes only when the caller gets a receipt. `--keep` leaves the actual client available for user input after its turn; for non-Pi clients continue or quit directly in that tab. Only Pi supports `ask` and `close` by receipt.

| Client | Reply source |
|---|---|
| Pi | Herdr-reported JSONL, only the new turn |
| Claude Code | Fresh session UUID and project JSONL |
| Codex | Herdr session binding and local rollout |
| OpenCode | Herdr session ID and native database export |
| Antigravity CLI (`agy`) | Herdr conversation ID and matching transcript |

Configure the corresponding Herdr session integration for Codex, OpenCode and agy before use. Unsupported clients cannot be delegated to, even if listed in configuration. No batch, print or headless fallback.

After six minutes of synchronous waiting, active native jobs return a receipt instead of being killed. A detached supervisor owns only the new tab, records a private pointer to the original turn, and checks the foreground process before closing. Use `pending` then `collect RECEIPT` from the same parent and project after an interruption. Collection reopens the transcript or export and checks task and answer digests. Missing confirmation is not success. Never automatically resubmit.

Run `node --test tests/herdr-*.test.mts` for offline checks. GOAL acceptance requires `python3 tests/check_herdr_goal.py` on Linux from a checkout already trusted by Pi and agy. This runs live Pi and agy turns on the configured accounts. Claude, Codex and OpenCode use real interactive clients with local test providers. Install the Herdr integrations first; the fixture requires an already reviewed Codex SessionStart hook and OpenCode’s installed plugin dependencies. No test approves dialogs. It checks process exit and UI residue before teardown.

[Evaluation](https://github.com/norepfy/pi-herdr-subagents/blob/b4f671c1a8290e4fa9cd0c93c48cb0c339629af8/experiments/delegation/README.md) · [Archived stateful helper](https://github.com/norepfy/pi-herdr-subagents/blob/b4f671c1a8290e4fa9cd0c93c48cb0c339629af8/experiments/delegation/stateful/herdr-delegation/README.md)
