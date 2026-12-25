<p align="center">
  <a href="assets/pi-buff.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi power-up potion"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  Extensions, skills, and prompts for long-running tasks in <a href="https://pi.dev/">Pi</a>.<br>
  <a href="README.zh.md">简体中文</a>
</p>

> `/goal` Fix the dashboard filters that reset on refresh. Verify the fix in my signed-in Chrome session. Run the tests in the background with pi-wake and report back here. Don't push.

**pi-goal** keeps Pi on task. **pi-browse** lets it reproduce the bug and verify the fix in Chrome. If the context fills up, **pi-compact** creates a [local checkpoint](https://github.com/norepfy/pi-buff/blob/main/tests/packages/pi-compact/README.md) without a model call. Pi can still look up the original tool output. **pi-wake** watches the tests and sends their exit status back to the same session.

## Quick start

Run `npx pibuff` or `bunx pibuff` in the target project (Node.js 22.20+; extensions also need Pi and Git). Check to install, uncheck to uninstall. `pi-buff` is a catalog, not a package for `pi install`.

> [!IMPORTANT]
> Project extension changes pass `--approve` to Pi, trusting project files for that command. Only use trusted projects. Before connecting signed-in Chrome, read the [pi-browse trust boundary](https://github.com/norepfy/pi-browse#readme).

To select the four extensions above (Pi 1.10+, Chrome 120+, Python 3.8+):

```sh
npx pibuff --package pi-goal pi-browse pi-compact pi-wake
```

Choose a scope and confirm. Restart Pi or run `/reload`, then follow `/setup-browse` to connect Chrome.

<details>
<summary>CLI examples, paths, and updates</summary>

- Skills install to `.agents/skills/` (Project) or `~/.agents/skills/` (Global).
- Prompts and extensions use `.pi/` or `~/.pi/agent/` (override with `PI_CODING_AGENT_DIR`).

```sh
npx pibuff --help
npx pibuff --skill transcribe --prompt sharpen
npx pibuff@latest check
npx pibuff@latest update
```

- **Non-TTY:** `update` requires `-y`; installs require `-p`/`--project` or `-g`/`--global`, `-y`, and resource selectors.
- **Scopes & updates:** `check` is read-only. `update` checks first and by default lists only available or interrupted updates. Both commands scan installed Project and Global resources unless narrowed with `-p`/`--project`, `-g`/`--global`, or selectors.
- **Catalog refresh:** Even `--help` checks the upstream catalog via Git. Pinning `pibuff` pins the CLI, not the resources. If the refresh fails, the CLI falls back to a cached or bundled catalog and skips stale prompt updates.
- **Skills & prompts:** Skills are managed by `npx skills`. Prompt updates are opt-in: select them interactively or pass `--prompt` to overwrite local copies. Bulk `update -y` skips them by default.
- **Extensions:** Managed by `pi install`, `pi remove` and `pi update`. Project operations trust project settings (`--approve`), including `update -y`. Pi updates may discard local changes and run dependency installation. Only use trusted projects and extensions.
- **From source:** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`.

</details>

## Extensions

| Extension | Purpose |
| --- | --- |
| [pi-browse](https://github.com/norepfy/pi-browse) | Connect to signed-in Chrome with `/setup-browse` ([trust boundary](https://github.com/norepfy/pi-browse#readme)) |
| [pi-codex](https://github.com/norepfy/pi-codex) | Codex limits and resets |
| [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall for long sessions (no model calls) |
| [pi-footer](https://github.com/norepfy/pi-footer) | Responsive terminal footer |
| [pi-goal](https://github.com/norepfy/pi-goal) | Run a goal with `/goal`, Esc to stop |
| [pi-lark](https://github.com/norepfy/pi-lark) | Feishu / Lark bot (trusted projects only) |
| [pi-peer](https://github.com/norepfy/pi-peer) | Message named local Pi sessions in the same account profile |
| [pi-search](https://github.com/norepfy/pi-search) | Search the web and read pages and PDFs. Configure sources with `/setup-search` |
| [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) |

To install a single skill without `pibuff`: `bunx skills add norepfy/pi-buff --skill transcribe` (or `npx skills ...`).

## Contents

```text
pi-buff/
├── cli/                            # pibuff CLI
├── skills/
│   ├── agent-delegation/           # Delegate tasks in Herdr or Tern (Bun or Node.js 22.19+)
│   ├── agent-link/                 # Share files and messages (Python 3 + cloudflared; Pi also needs pi-wake)
│   ├── bilibili-download/          # Download Bilibili videos as MP4 (Python 3)
│   ├── bitter-lesson/              # Test assumptions against project goals
│   └── transcribe/                 # Transcribe via Doubao cloud (Python 3 + FFmpeg)
├── prompts/                        # Pi slash commands
│   ├── setup-flake.md              # Set up a Nix flake (direnv + nix-direnv)
│   ├── tune-pi-context.md          # Tune context limits and codemode
│   ├── khazix/                     # aka 数字生命卡兹克
│   │   └── reduce-architecture-entropy.md
│   └── poteto/                     # aka Lauren Tan
│       ├── audit-agent-context.md
│       ├── reframe.md
│       └── sharpen.md
├── packages/                       # Pi extension submodules (listed above)
└── tests/                          # CLI, skill, and extension tests/benchmarks
```

## Local development

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git
cd pi-buff
```

Existing checkouts: `git submodule update --init --recursive`. When updating an extension, commit and push its submodule branch before updating the pointer here.

```sh
npm ci && npm test                     # pibuff CLI
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests  # Skills, pi-footer and pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional
```
