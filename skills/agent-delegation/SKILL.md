---
name: agent-delegation
description: Delegate work to interactive coding agents in Herdr or Tern.
---

Run `<skill directory>/scripts/delegate --help` in the project. Verify results before dependent work: `submitted`, notifications and process exits are not completion.

- **User conversation:** use `--async` for run, batch, ask and collect. Never sleep or poll. With `wake:true`, yield for pi-wake. Otherwise, if your host resumes you on background completion, start `delegate wait RECEIPT...` as a native background task and yield. A background PID alone is not a wake. Without auto-resume, explain at dispatch how to check back. On return, check `pending` and `collect --async`; re-arm an interrupted background wait for outstanding receipts.
- **Delegated worker:** ending your turn can close your tab even with `wake:true`. Gather dependencies before replying: use bounded synchronous calls (omit `--async`), then `collect` outstanding receipts if needed. If still unfinished, explicitly report pending work to your parent.

Beyond the shortcut, consult native skills or docs as needed: [Herdr](references/herdr.md), [Tern](references/tern.md). [Model limits](references/configure.md).
