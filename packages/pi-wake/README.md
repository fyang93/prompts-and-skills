# @norepfy/pi-wake

Deliver timers and background events to the Pi session that requested them. The package includes a Pi extension, the `pi-wake` skill and its Python 3 CLI. No separate skill install or TypeScript build is needed.

## Install

Requires Python 3.8+ on PATH as `python3` (standard library only).

```sh
pi install --local npm:@norepfy/pi-wake
```

Omit `--local` to install for the current user. To uninstall, run `pi remove --local npm:@norepfy/pi-wake` with the same scope.

For local development, install a trusted checkout instead: `pi install --local /absolute/path/to/pi-kit/packages/pi-wake`. Keep the checkout available.

## Use

Restart Pi or run `/reload`, then try:

```text
/skill:pi-wake Remind me in 10 minutes to check the build.
/skill:pi-wake List this session's timers.
```

In the terminal, the footer shows the next timer and pending events for this session. It disappears when the queue is empty. Run `/wake` to inspect events or select a timer and confirm cancellation without calling the model. Press Esc to leave it unchanged. Events wait while the menu is open. Only reported events are visible, not the processes that produce them.

The extension runs in Pi's interactive and RPC modes. It waits for the current turn to finish and leaves draft input alone. If Pi is closed, resume the same session to catch up. A wake can start a new model turn.

Timers and event metadata are stored under `${XDG_CACHE_HOME:-~/.cache}/pi-wake/`, grouped by session. The [bundled skill](skills/pi-wake/SKILL.md) documents the CLI. External producers such as agent-link can send receipts to the same session; pi-wake does not install agent-link.
