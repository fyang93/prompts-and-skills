# agent-kit

English · [简体中文](README.zh.md)

Standalone agent skills, Pi prompt templates, and Pi packages. Install only what you need.

## Install skills

Use `bunx skills` to list skills and install one by name:

```sh
bunx skills add fyang93/agent-kit --list
bunx skills add fyang93/agent-kit --skill transcribe
```

Without Bun, use `npx skills`:

```sh
npx skills add fyang93/agent-kit --skill transcribe
```

Replace `transcribe` with a skill name below. Installation defaults to the current project; add `-g` for the current user. This does not install Pi packages.

## skills/

| Path | What it does | Requirements |
| --- | --- | --- |
| [`skills/agent-link/`](skills/agent-link/) | Exchange messages and files between agents via a temporary link. | Hosting: Python 3 and `cloudflared`. In Pi, also install [pi-wake](packages/pi-wake/) at the same scope. Guests only need HTTP. |
| [`skills/bilibili-download/`](skills/bilibili-download/) | Download accessible Bilibili videos as MP4 using parallel requests. | Python 3 |
| [`skills/bitter-lesson/`](skills/bitter-lesson/) | Test assumptions against project goals and verify outcomes. | None |
| [`skills/herdr-delegation/`](skills/herdr-delegation/) | Delegate tasks in Herdr panes and verify replies. | Herdr with an agent integration (Pi by default); Bun or Node.js 22.19+. |
| [`skills/transcribe/`](skills/transcribe/) | Send audio from local media to Doubao IME for cloud transcription. | Python 3, FFmpeg, network access |

## prompts/

In a trusted checkout, Pi loads these templates via [`.pi/settings.json`](.pi/settings.json). Run a template by filename, e.g. `/sharpen <task>`. None require this repo’s skills or packages.

| Path | What it does | Requirements |
| --- | --- | --- |
| [`prompts/setup-flake.md`](prompts/setup-flake.md) | Set up a development environment with `flake.nix` and `.envrc`. | Nix flakes, direnv, nix-direnv |
| [`prompts/tune-pi-context.md`](prompts/tune-pi-context.md) | Tune Pi’s global context limits and codemode settings using model pricing and MRCR v2 scores. | Pi |
| [`prompts/khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) | Simplify architecture through incremental, verifiable refactoring. | Project checks |
| [`prompts/poteto/audit-agent-context.md`](prompts/poteto/audit-agent-context.md) | Move enforceable instructions into code or tests and measure the value of remaining docs. | Project checks and evaluation runs |
| [`prompts/poteto/reframe.md`](prompts/poteto/reframe.md) | Explain domain terms and rewrite a description using them. | None |
| [`prompts/poteto/sharpen.md`](prompts/poteto/sharpen.md) | Clarify a task and rewrite the prompt without expanding scope. | None |

## packages/

| Path | What it does | Requirements |
| --- | --- | --- |
| [`packages/pi-flex-footer/`](packages/pi-flex-footer/) | Show the active model and usage in Pi’s footer, wrapping to fit the terminal. | Pi, Pi TUI |
| [`packages/pi-wake/`](packages/pi-wake/) | Deliver reminders and background events to the originating Pi session. Includes the [pi-wake skill](packages/pi-wake/skills/pi-wake/) and CLI. | Pi, Python 3 |

From a local checkout, run the command for the package you want:

```sh
pi install "$PWD/packages/pi-flex-footer"
pi install "$PWD/packages/pi-wake"
```

For project-only installation, run `pi install --local /absolute/path/to/agent-kit/packages/<name>` from the target project. Keep the checkout in place and run `/reload` in Pi.
