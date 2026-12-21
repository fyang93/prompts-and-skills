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
│   ├── khazix/
│   │   └── reduce-architecture-entropy.md  # Refactor in verifiable steps
│   └── poteto/
│       ├── audit-agent-context.md  # Turn agent instructions into checks
│       ├── reframe.md              # Rewrite requests using domain terms
│       └── sharpen.md              # Clarify tasks without expanding scope
└── packages/                       # Pi extensions
    ├── pi-codex-plan/              # Show Codex limits, reset credits and announcements
    ├── pi-flex-footer/             # Fit model and usage stats to terminal width (Pi TUI)
    ├── pi-lark-bot/                # Standalone Feishu / Lark bot for Herdr (opt-in, Node.js 22+)
    └── pi-wake/                    # Send reminders and background events to Pi sessions (Python 3)
```

## Install Pi extensions

Install only what you need. Run the Lark command from a trusted project:

```sh
pi install npm:@norepfy/pi-codex-plan
pi install npm:@norepfy/pi-flex-footer
pi install npm:@norepfy/pi-wake
pi install --local npm:@norepfy/pi-lark-bot
```

`pi-wake` includes its skill and CLI and requires Python 3.8+. See [Lark setup](packages/pi-lark-bot/). If you installed this repository via Git, use `pi remove` on the old source in the same scope before switching to avoid duplicate extensions. Run `/reload` after installation.
