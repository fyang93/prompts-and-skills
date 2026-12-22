# pi-kit

[简体中文](README.zh.md)

> [!IMPORTANT]
> **Do not install `pi-kit` with `pi install`.** This repository is an index of [Pi](https://pi.dev/) extensions, skills, and prompts, not a Pi package. Choose an extension below or [install a single skill](#install-a-skill). No clone is needed.

These resources have only been tested in Pi. Other agent harnesses may require changes.

## Install Pi extensions

| Extension | Purpose | Install |
| --- | --- | --- |
| [pi-codex-plan](https://github.com/norepfy/pi-codex-plan) | Codex limits and resets | `pi install git:github.com/norepfy/pi-codex-plan` |
| [pi-flex-footer](https://github.com/norepfy/pi-flex-footer) | Responsive terminal footer | `pi install git:github.com/norepfy/pi-flex-footer` |
| [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) | `pi install git:github.com/norepfy/pi-wake` |
| [pi-lark-bot](https://github.com/norepfy/pi-lark-bot) | Feishu / Lark bot for trusted projects only | `pi install --local git:github.com/norepfy/pi-lark-bot` |
| [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome access. [Read the trust boundary first](https://github.com/norepfy/pi-browse#readme). | `pi install git:github.com/norepfy/pi-browse` |

If you have an older installation, check `pi list` and remove the old source with `pi remove <old-source>` first (add `--local` for project installs).

## Install a skill

Use `--skill` to select one skill, for example `transcribe`:

```sh
bunx skills add norepfy/pi-kit --skill transcribe
# Without Bun:
npx skills add norepfy/pi-kit --skill transcribe
```

## Directory

```text
pi-kit/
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
└── packages/                       # Pi extensions
    ├── dev/                        # Tests, benchmarks and results (parent repository)
    ├── pi-browse/                  # Use signed-in Chrome tabs (one-time Chrome companion setup)
    ├── pi-codex-plan/              # Show Codex limits, reset credits and announcements
    ├── pi-flex-footer/             # Fit model and usage stats to terminal width (Pi TUI)
    ├── pi-lark-bot/                # Standalone Feishu / Lark bot for Herdr (opt-in, Node.js 22+)
    ├── pi-search/                  # Search the web and read documents, including PDFs
    └── pi-wake/                    # Send reminders and background events to Pi sessions (Python 3)
```

## Local development

Extensions under `packages/pi-*/` are Git submodules. Tests, benchmarks and results live in [packages/dev/](packages/dev/) in the parent repository, outside the extension checkouts.

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-kit.git
cd pi-kit
```

For an existing checkout, run `git submodule update --init --recursive` after pulling. When you trust this checkout in Pi, [the project settings](.pi/settings.json) load local pi-flex-footer, pi-wake, skills and prompts. To update an extension, commit and push its branch first, then commit the updated submodule pointer here.

Run the relevant checks from the repository root:

```sh
python3 -m unittest discover -s tests  # Skills, pi-flex-footer and pi-wake
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional, isolated Chrome integration tests
```
