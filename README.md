# pi-buff

[简体中文](README.zh.md)

An index of [Pi](https://pi.dev/) extensions, skills, and prompts (tested in Pi only).

> [!IMPORTANT]
> Do not install `pi-buff` with `pi install` — it is not a Pi package. Use `pibuff` below or install items individually.

## Quick start

Run `npx pibuff` or `bunx pibuff` in the target project (Node.js 22.20+; extensions also need Pi and Git).

- Skills install to `.agents/skills/` (Project) or `~/.agents/skills/` (Global).
- Prompts and extensions use `.pi/` or `~/.pi/agent/` (override with `PI_CODING_AGENT_DIR`).
- Check to install, uncheck to uninstall. Restart Pi or run `/reload` when done.

```sh
npx pibuff --help
npx pibuff --skill transcribe --prompt sharpen
npx pibuff --all --project -y
npx pibuff@latest check
npx pibuff@latest update -y
```

<details>
<summary>CLI notes</summary>

- **Non-TTY:** `update` requires `-y`; installs require `-p`/`--project` or `-g`/`--global`, `-y`, and resource selectors.
- **Scopes & updates:** `check` is read-only. `update` checks first and by default lists only available or interrupted updates. Both commands scan installed Project and Global resources unless narrowed with `-p`/`--project`, `-g`/`--global`, or selectors.
- **Catalog refresh:** Fetch the latest catalog via Git (including `--help`). On failure, use the cached or bundled catalog without applying stale prompt updates.
- **Skills & prompts:** Skills are managed by `npx skills`. Prompt updates are opt-in: select them interactively or pass `--prompt` to overwrite local copies. Bulk `update -y` skips them by default.
- **Extensions:** Managed by `pi install`, `pi remove` and `pi update`. Project operations trust project settings (`--approve`), including `update -y`. Pi updates may discard local changes and run dependency installation. Only use trusted projects and extensions.
- **From source:** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`.

</details>

## Extensions

| Extension | Purpose | Install |
| --- | --- | --- |
| [pi-browse](https://github.com/norepfy/pi-browse) | Connect to signed-in Chrome with `/setup-browse` ([trust boundary](https://github.com/norepfy/pi-browse#readme)) | `pi install git:github.com/norepfy/pi-browse` |
| [pi-codex](https://github.com/norepfy/pi-codex) | Codex limits and resets | `pi install git:github.com/norepfy/pi-codex` |
| [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall for long sessions (no model calls) | `pi install git:github.com/norepfy/pi-compact` |
| [pi-footer](https://github.com/norepfy/pi-footer) | Responsive terminal footer | `pi install git:github.com/norepfy/pi-footer` |
| [pi-goal](https://github.com/norepfy/pi-goal) | Run a goal with `/goal`, Esc to stop | `pi install git:github.com/norepfy/pi-goal` |
| [pi-lark](https://github.com/norepfy/pi-lark) | Feishu / Lark bot (trusted projects only) | `pi install --local git:github.com/norepfy/pi-lark` |
| [pi-search](https://github.com/norepfy/pi-search) | Search the web and read pages and PDFs. Configure sources with `/setup-search` | `pi install git:github.com/norepfy/pi-search` |
| [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) | `pi install git:github.com/norepfy/pi-wake` |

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
