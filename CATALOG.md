# pi-buff catalog

[Install and update](README.md) · [简体中文](CATALOG.zh.md) · [Family portrait](assets/pi-buff-family.png)

<p align="center">
  <img src="assets/workflow.svg" alt="Typical pi-buff workflow: Set GOAL.md, discuss and split with agent-delegation, run /goal, verify with pi-wake and pi-browse, cross-review with Claude and agy before pushing." width="100%">
</p>

Define `GOAL.md` with [bitter-lesson](skills/bitter-lesson/SKILL.md), collaborate with Claude/agy via [agent-delegation](skills/agent-delegation/README.md), then kick off `/goal`:

> `/goal` Work against `GOAL.md`. Align with Claude first, prove before/after gains with tests, and get Claude + agy cross-review before pushing.

Install the workflow bundle above (Pi 1.10+, Chrome 120+, Python 3.8+):

```sh
npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
```

Pick a scope, confirm, run `/reload` (or restart Pi), then run `/setup-browse`. *(Add `--prompt audit-agent-context reduce-architecture-entropy` for reusable review gates in `GOAL.md`.)*

## Extensions (9)

Instead of `pibuff` (Git), you can install extensions directly from npm as `npm:pi-buff-<suffix>` (e.g., `pi install npm:pi-buff-peer`; extensions only, not skills; choose one source per extension and remove the old one first in its original scope before switching).

| | Extension | Purpose |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome via `/setup-browse` ([trust boundary](https://github.com/norepfy/pi-browse#readme)) |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | Codex limits and resets |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall (zero model calls) |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | Responsive terminal footer |
| <img src="assets/pi-goal.png" width="36" height="36" alt=""> | [pi-goal](https://github.com/norepfy/pi-goal) | Keep pushing a `/goal`; Esc to stop |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | Feishu / Lark bot (trusted projects only) |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | Message local Pi sessions by name, even from an unnamed session |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | Web search, pages, and PDFs (`/setup-search`) |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) |

## Skills (5)

| | Skill | Purpose |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.md) | Delegate in Herdr or Tern (Bun or Node.js 22.19+) |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](skills/agent-link/README.md) | Cross-device deposit inbox (Python 3 + `cloudflared`) |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/SKILL.md) | Download accessible Bilibili videos as MP4 (Python 3) |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | Test assumptions against project goals |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/SKILL.md) | Cloud ASR via Doubao IME (Python 3 + FFmpeg; uploads audio) |

Single skill: `bunx skills add norepfy/pi-buff --skill transcribe` (or `npx skills ...`).

## Prompts

Slash commands in [`prompts/`](prompts/): `setup-flake.md` (Nix flake + direnv), `tune-pi-context.md` (context limits & codemode), [`khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md), and [`poteto/`](prompts/poteto/) (`audit-agent-context.md`, `reframe.md`, `sharpen.md`).
