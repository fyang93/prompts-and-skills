# Configure delegation by conversation

Keep setup simple. Do not install, authenticate, launch a task or write credentials.

1. Run `<skill directory>/scripts/delegate config` and summarize what is active.
2. Ask only for missing choices: project or global, which harnesses to limit, and exact model IDs (check with the harness's model list if needed).
   - Allowing another harness (e.g. Claude) without limiting models is session-scoped via `--user-requested`, not a config entry. Don't add `"claude": {}` expecting it to grant access.
3. Show the target file and proposed JSON diff. Example:

```json
{"harnesses":{"pi":{"models":["provider/model-a","provider/model-b"]}}}
```

4. After confirmation, edit only that file (preserving other settings; don't commit local preferences), re-run `delegate config`, and give one usage example without running it.

## Rules

- **Project overrides global**: global is the fallback for omitted harnesses or model lists. Changes take effect immediately.
- **Allowlist ≠ authorization**: model lists only constrain selection (the first model is the default when `--model` is omitted). A new session requires `--user-requested` again for cross-harness dispatch.
- Revoke a session cross-harness grant with `<skill directory>/scripts/delegate revoke --kind NAME` (prevents new launches; does not stop already-running tasks).
