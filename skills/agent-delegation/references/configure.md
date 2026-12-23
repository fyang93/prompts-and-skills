# Configure delegation by conversation

Keep setup simple. Do not install, authenticate, launch a task or write credentials.

1. Run `<skill directory>/scripts/delegate config` and summarize what is active.
2. Ask only for missing choices: project or global, which harnesses to enable/limit, and exact model IDs (check with the harness's model list if needed).
   - Adding a harness under `harnesses` (e.g. `"claude": {}` or with `"models": [...]`) authorizes cross-harness dispatch from non-delegated sessions without repeating `--user-requested` in every new session.
   - An unconfigured harness can still be enabled per session via `--user-requested`.
3. Show the target file and proposed JSON diff. Example:

```json
{"harnesses":{"pi":{"models":["provider/model-a","provider/model-b"]}}}
```

4. After confirmation, edit only that file (preserving other settings; don't commit local preferences), re-run `delegate config`, and give one usage example without running it.

## Rules

- **Project overrides global**: global is the fallback for omitted harnesses or model lists. Changes take effect immediately.
- **Configured = pre-authorized**: harnesses listed in `agent-delegation.json` do not require `--user-requested` in non-delegated sessions (delegated child sessions still cannot self-authorize cross-harness). Model lists constrain selection (the first model is the default when `--model` is omitted).
- Unconfigured harnesses require `--user-requested` once per session for cross-harness dispatch.
- Revoke a grant for the current session with `<skill directory>/scripts/delegate revoke --kind NAME` (works for both configured and session-granted harnesses; prevents new launches and does not stop already-running tasks).
