# @fyang93/pi-wake

Deliver timers and background events to the Pi session that requested them. The package includes a Pi extension, the `pi-wake` skill and its Python 3 CLI. No separate skill install or TypeScript build is needed.

## Install

From the target project, point Pi at a trusted checkout:

```sh
pkg=/absolute/path/to/prompts-and-skills/packages/pi-wake
pi install --local "$pkg"
```

Omit `--local` to install for the current user. Keep the checkout available. To remove it, run `pi remove --local "$pkg"` with the same scope and path.

Once published to npm, the equivalent project install will be `pi install --local npm:@fyang93/pi-wake`. Choose one source, not both.

## Use

Restart Pi or run `/reload`, then try:

```text
/skill:pi-wake Remind me in 10 minutes to check the build.
/skill:pi-wake List this session's timers.
```

The extension runs in Pi's interactive and RPC modes. It waits for the current turn to finish and leaves draft input alone. If Pi is closed, resume the same session to catch up. A wake can start a new model turn.

Timers and event metadata are stored under `${XDG_CACHE_HOME:-~/.cache}/pi-wake/`, grouped by session. The [bundled skill](skills/pi-wake/SKILL.md) documents the CLI. External producers such as agent-link can send receipts to the same session; pi-wake does not install agent-link.
