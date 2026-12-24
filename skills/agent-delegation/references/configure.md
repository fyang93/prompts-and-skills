# Configure delegation by conversation

1. Run `scripts/delegate config` and summarize the active policy. Pi shows only exact matches from `pi --no-extensions --list-models`; the first is the default. No matches means no dispatch.
2. Ask only for missing choices: project or global, harnesses, exact model IDs. Project lists override global ones. Adding a harness (even `"claude": {}`) authorizes cross-harness use in non-delegated sessions. For session-only access, use `--user-requested` instead.
3. Preview the target file and diff **from the saved JSON**, preserving unavailable models unless asked to remove them. Example:
   `{"harnesses":{"pi":{"models":["provider/model-a","provider/model-b"]}}}`
4. After confirmation, edit only that file, recheck `delegate config`, and show a usage example without running it. Don't install, authenticate, store credentials or commit preferences.
