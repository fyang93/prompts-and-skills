<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi power-up potion"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  Help <a href="https://pi.dev/">Pi</a> keep its place, verify work, and report back on long tasks.<br>
  <a href="README.zh.md">简体中文</a>
</p>

<p align="center">
  <img src="assets/workflow.svg" alt="Typical pi-buff workflow: Set GOAL.md, discuss and split with agent-delegation, run /goal, verify with pi-wake and pi-browse, cross-review with Claude and agy before pushing." width="100%">
</p>

Define `GOAL.md` with [bitter-lesson](skills/bitter-lesson/SKILL.md), collaborate with Claude/agy via [agent-delegation](skills/agent-delegation/README.md), then kick off `/goal`:

> `/goal` Work against `GOAL.md`. Align with Claude first, prove before/after gains with tests, and get Claude + agy cross-review before pushing.

## Quick start

Run `npx pibuff` or `bunx pibuff` in your project (requires Node.js 22.20+ and Git; extensions also need Pi). Check to install, uncheck to uninstall. `pi-buff` is a catalog, not a `pi install` package.

> [!IMPORTANT]
> Project extension changes pass `--approve` to Pi, trusting project files for that command. Use trusted projects only. Read the [pi-browse trust boundary](https://github.com/norepfy/pi-browse#readme) before connecting signed-in Chrome.

Install the workflow bundle above (Pi 1.10+, Chrome 120+, Python 3.8+):

```sh
npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
```

Pick a scope, confirm, run `/reload` (or restart Pi), then run `/setup-browse`. *(Add `--prompt audit-agent-context reduce-architecture-entropy` for reusable review gates in `GOAL.md`.)*

<details>
<summary>CLI examples, paths, and update caveats</summary>

- **Paths:** Skills → `.agents/skills/` or `~/.agents/skills/`. Prompts & extensions → `.pi/` or `~/.pi/agent/` (override: `PI_CODING_AGENT_DIR`).
- **Examples:** `npx pibuff --help` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **Non-TTY:** `update` needs `-y`; installs need `-p`/`--project` or `-g`/`--global`, `-y`, and selectors.
- **Scopes & updates:** `check` is read-only. `update` checks first and lists only available or interrupted updates. Both scan Project and Global unless narrowed with `-p`, `-g`, or selectors.
- **Pinned CLI vs upstream:** Even `--help` refreshes the catalog via Git. Pinning `pibuff` pins the CLI, not resources. If refresh fails, the CLI warns and uses a verified local cache, skipping prompt updates. Without a usable cache it reports an error.
- **Skills & prompts:** Skills use `npx skills`. Prompt updates are opt-in (pass `--prompt` or select interactively to overwrite local copies); bulk `update -y` skips them.
- **Extensions:** Managed by `pi install`/`remove`/`update`. Project actions pass `--approve` (including `update -y`). Pi updates may discard local changes and install dependencies.
- **From source:** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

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

| Slash command | Purpose |
| --- | --- |
| [`/setup-flake`](prompts/setup-flake.md) | Create a Nix development environment with `flake.nix` and `.envrc`. |
| [`/tune-pi-context`](prompts/tune-pi-context.md) | Configure Pi’s context limits and codemode. |
| [`/reduce-architecture-entropy`](prompts/khazix/reduce-architecture-entropy.md) | Refactor in small steps and verify each change. |
| [`/audit-agent-context`](prompts/poteto/audit-agent-context.md) | Audit agent instructions and move enforceable rules into code or tests. |
| [`/reframe`](prompts/poteto/reframe.md) | Rewrite a description using the field’s terminology. |
| [`/sharpen`](prompts/poteto/sharpen.md) | Clarify the task and its success criteria without expanding scope. |

<details>
<summary>Local development</summary>

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git && cd pi-buff
# Existing checkout: git submodule update --init --recursive
npm ci && npm test
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # optional
```

Push submodule branch commits before updating pointers here.

</details>
