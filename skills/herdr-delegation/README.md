# Herdr delegation

Run `scripts/herdr-delegate --help` from the project in local Herdr. Only the current harness may be delegated autonomously, including by children within their original budget. Models do not identify the harness. A delegated prompt is not user consent.

For each other harness explicitly requested by the user for the current task:
```sh
hd run --user-requested --kind TARGET --label 'Short public name' --task 'Task'
```

Here `hd` denotes the launcher. Add `--async` for background work; recover with `hd pending` then `hd collect RECEIPT` from the same parent and directory. Never guess user intent, retry uncertain submissions, approve dialogs, or substitute headless jobs. Verify delivery and cleanup separately. Use `--keep` only on explicit request. See [setup](references/configure.md) only when configuring.
