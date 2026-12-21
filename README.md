# pi-kit

[简体中文](README.zh.md)

The extensions, skills, and prompts in this repository have only been tested in [Pi](https://pi.dev/). Compatibility with other agent harnesses isn’t guaranteed. Feel free to adapt them to your setup.

## Install a skill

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
│   ├── herdr-delegation/           # Delegate tasks in Herdr (Bun or Node.js 22.19+)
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
    ├── pi-browse/                  # Use signed-in Chrome tabs (one-time Chrome companion setup)
    ├── pi-codex-plan/              # Show Codex limits, reset credits and announcements
    ├── pi-flex-footer/             # Fit model and usage stats to terminal width (Pi TUI)
    ├── pi-lark-bot/                # Standalone Feishu / Lark bot for Herdr (opt-in, Node.js 22+)
    └── pi-wake/                    # Send reminders and background events to Pi sessions (Python 3)
```

## Install Pi extensions

Each extension is a separate npm package. Run only the commands you need, and install Lark from a trusted project:

```sh
pi install npm:pi-codex-plan
pi install npm:pi-flex-footer
pi install npm:@norepfy/pi-wake
pi install --local npm:pi-lark-bot
```

Install `pi-browse` from this checkout. It gives processes running as your user access to signed-in pages. Read the [setup and trust boundary](packages/pi-browse/) first.

`pi-wake` includes its skill and CLI and requires Python 3.8+. See [Lark setup](packages/pi-lark-bot/).

## Local development

Work in the relevant directory under `packages/`. There’s no root `npm install` step. When you trust this checkout in Pi, [the project settings](.pi/settings.json) load the local copies of `pi-flex-footer` and `pi-wake` instead of their global npm versions, along with the repository’s skills and prompts.

Run the relevant checks from the repository root:

```sh
python3 -m unittest discover -s tests  # Skills, pi-flex-footer and pi-wake
(cd packages/pi-browse && npm ci && npm run typecheck && npm test)
npm --prefix packages/pi-codex-plan test
(cd packages/pi-lark-bot && npm ci && npm run typecheck && npm test)
```
