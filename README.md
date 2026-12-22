# pi-buff

[简体中文](README.zh.md)

> [!IMPORTANT]
> **Do not install `pi-buff` with `pi install`.** This repository is an index of [Pi](https://pi.dev/) extensions, skills, and prompts, not a Pi package. Use the picker below or install an [extension](#install-pi-extensions) or [skill](#install-a-skill) individually.

These resources have only been tested in Pi. Other agent harnesses may require changes.

## Manage resources with pibuff

Run `npx pibuff` or `bunx pibuff` from the target project. To run from source, run `npm ci` in this checkout, then `node /path/to/pi-buff/cli/pibuff.mjs` from the target directory. Requires Node.js 20.12+, plus Pi and Git for extensions.

1. Choose **Project** or **Global**. Skills go only to `.agents/skills/` under the current directory or your home directory, respectively. Prompts and extensions use `.pi/` or `~/.pi/agent/` (overridable with `PI_CODING_AGENT_DIR`).
2. Only items installed in the chosen scope start checked. The other scope is shown for reference. Use ↑/↓ and Space to toggle items, then Enter. Checking installs, unchecking uninstalls, and untouched items stay as they are.
3. Review the installs and removals, then confirm. Extensions use `pi install` / `pi remove`; project changes require trusting project files for those commands. Remove externally managed files with their original installer.

The picker checks both scopes, including `npx skills` copies, legacy Pi skill directories and registered extensions. It also recognizes the previous repository names (`norepfy/pi-kit`, `norepfy/agent-kit`, `fyang93/agent-kit`, `fyang93/my-skills`). Matched resources are skipped without migrating them. A hidden `.pibuff-*.json` file beside each new skill or prompt records its installed content hash. Updates are relative to this CLI's bundled files, not a network check. Changed, unknown or pinned resources are never overwritten.

Restart Pi or run `/reload`. Pi loads local resources only in trusted projects.

Use `--help` to list resource names. Resource flags only install; omitted items are never removed. Flags skip the corresponding prompts. Without a terminal, specify resources, scope and `-y` (also approves project trust for local package installs). Quote `'*'` to select a whole category.

```sh
npx pibuff --skill transcribe agent-link --prompt sharpen
npx pibuff --skill transcribe --package pi-wake --project -y
npx pibuff --prompt '*' --global --yes
npx pibuff --all --project -y
```

## Install Pi extensions

| Extension | Purpose | Install |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | Codex limits and resets | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | Responsive terminal footer | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | Feishu / Lark bot for trusted projects only | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-search](https://github.com/norepfy/pi-search) | Search the web and read pages and PDFs | `pi install git:github.com/norepfy/pi-search` |
| [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome access. [Read the trust boundary first](https://github.com/norepfy/pi-browse#readme). | `pi install git:github.com/norepfy/pi-browse` |

If you have an older installation, check `pi list` and remove the old source with `pi remove <old-source>` first (add `--local` for project installs).

## Install a skill

Use `--skill` to select one skill, for example `transcribe`:

```sh
bunx skills add norepfy/pi-buff --skill transcribe
# Without Bun:
npx skills add norepfy/pi-buff --skill transcribe
```

## Directory

```text
pi-buff/
├── cli/                            # pibuff command-line installer
├── skills/
│   ├── agent-link/                 # Share files and messages (host: Python 3 + cloudflared; Pi also needs pi-wake)
│   ├── bilibili-download/          # Download Bilibili videos as MP4 (Python 3)
│   ├── bitter-lesson/              # Test assumptions against project goals
│   ├── agent-delegation/           # Delegate tasks in Herdr or Tern (Bun or Node.js 22.19+)
│   └── transcribe/                 # Transcribe via Doubao cloud (Python 3 + FFmpeg)
├── prompts/                        # Pi slash commands
│   ├── setup-flake.md              # Set up a Nix flake (direnv + nix-direnv)
│   ├── tune-pi-context.md          # Tune context limits and codemode
│   ├── khazix/                     # aka 数字生命卡兹克
│   │   └── reduce-architecture-entropy.md  # Refactor in verifiable steps
│   └── poteto/                     # aka Lauren Tan
│       ├── audit-agent-context.md  # Turn agent instructions into checks
│       ├── reframe.md              # Rewrite requests using domain terms
│       └── sharpen.md              # Clarify tasks without expanding scope
├── tests/
│   ├── cli/                        # pibuff CLI tests
│   ├── skills/                     # Tests and experiments by skill, including bitter-lesson
│   └── packages/                   # Extension tests, benchmarks and results
└── packages/                       # Pi extensions
    ├── pi-browse/                  # Use signed-in Chrome tabs (one-time Chrome companion setup)
    ├── pi-codex-plan/              # Show Codex limits, reset credits and announcements
    ├── pi-flex-footer/             # Fit model and usage stats to terminal width (Pi TUI)
    ├── pi-lark-bot/                # Standalone Feishu / Lark bot for Herdr (opt-in, Node.js 22+)
    ├── pi-search/                  # Search the web and read documents, including PDFs
    └── pi-wake/                    # Send reminders and background events to Pi sessions (Python 3)
```

## Local development

Each extension under `packages/pi-*/` is a Git submodule. Tests and experiment results stay in [tests/](tests/) in the parent repository and are not installed with extensions or skills. See [tests/skills/bitter-lesson/](tests/skills/bitter-lesson/) for the skill experiments and [tests/packages/](tests/packages/) for extension checks and benchmarks.

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git
cd pi-buff
```

For an existing checkout, run `git submodule update --init --recursive` after pulling. When you trust this checkout in Pi, [the project settings](.pi/settings.json) load local extensions, skills and prompts. To update an extension, commit and push its branch first, then commit the updated submodule pointer here.

Run the relevant checks from the repository root:

```sh
npm ci && npm test                     # pibuff CLI
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests  # Skills, pi-flex-footer and pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional, isolated Chrome integration tests
```
