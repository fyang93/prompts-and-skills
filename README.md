# pi-buff

[简体中文](README.zh.md)

An index of [Pi](https://pi.dev/) extensions, skills, and prompts (tested in Pi only).

> [!IMPORTANT]
> Do not install `pi-buff` with `pi install` — it is not a Pi package. Use `pibuff` below or install items individually.

## Quick start

Run `npx pibuff` or `bunx pibuff` in the target project (Node.js 20.12+; extensions also need Pi and Git).

- Skills install to `.agents/skills/` (Project) or `~/.agents/skills/` (Global).
- Prompts and extensions use `.pi/` or `~/.pi/agent/` (override with `PI_CODING_AGENT_DIR`).
- Check to install, uncheck to uninstall. Restart Pi or run `/reload` when done.

```sh
npx pibuff --help
npx pibuff --skill transcribe agent-link --prompt sharpen
npx pibuff --skill transcribe --package pi-wake --project -y
npx pibuff --prompt '*' --global --yes
npx pibuff --all --project -y
npx pibuff@latest check
npx pibuff@latest update -y
npx pibuff@latest update --project --skill transcribe -y
npx pibuff@latest update --global -y
```

Without a subcommand, resource flags only install. Without a TTY, add `-y` for `update`, and specify `--project` (`-p`) or `--global` (`-g`), `-y`, and resources for installs. From source: `npm ci`, then `node /path/to/pi-buff/cli/pibuff.mjs`.

The CLI uses Git to refresh its catalog from the upstream repository, including for `--help`. If refresh fails it warns and uses a verified cache or the bundled catalog. In fallback mode it won’t update skills or prompts from a potentially older copy.

`check` leaves installations unchanged. Both commands default to installed resources across both Project and Global scopes; use `-p`/`--project`, `-g`/`--global`, or resource selectors to narrow them. Skills are installed, updated, and removed via `npx skills` (sharing `skills-lock.json` / `.skill-lock.json`). Prompts do not use a lockfile; interactive `update` pre-selects skills and packages while leaving prompts unchecked so you choose which ones to overwrite. Local skill edits, unknown sources, and pins are skipped.

Extensions use `pi install` / `pi remove`. Updates only fast-forward clean Pi-managed Git checkouts, without changing settings or the other scope. Only update trusted projects and extensions: Git and dependency installation can run code.

## Extensions

| Extension | Purpose | Install |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | Codex limits and resets | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | Responsive terminal footer | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | Feishu / Lark bot (trusted projects only) | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-search](https://github.com/norepfy/pi-search) | Search the web and read pages and PDFs | `pi install git:github.com/norepfy/pi-search` |
| [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome access ([trust boundary](https://github.com/norepfy/pi-browse#readme)) | `pi install git:github.com/norepfy/pi-browse` |
| [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall for long sessions (no model calls) | `pi install git:github.com/norepfy/pi-compact` |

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
python3 -m unittest discover -s tests  # Skills, pi-flex-footer and pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional
```
