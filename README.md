<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi power-up potion"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  Help <a href="https://pi.dev/">Pi</a> keep its place, verify work, and report back on long tasks.<br>
  <a href="README.zh.md">简体中文</a>
</p>

> `/goal` Fix the dashboard filters that reset on refresh. Verify the fix in my signed-in Chrome session. Run the tests in the background with pi-wake and report back here. Don't push.

**pi-goal** keeps Pi on task. **pi-browse** verifies the fix in Chrome. **pi-compact** saves a [local checkpoint](https://github.com/norepfy/pi-buff/blob/main/tests/packages/pi-compact/README.md) with no model call while keeping original tool output searchable. **pi-wake** reports test exit status back to the same session.

## Quick start

Run `npx pibuff` or `bunx pibuff` in your project (Node.js 22.20+; extensions also need Pi and Git). Check to install, uncheck to uninstall. `pi-buff` is a catalog, not a `pi install` package.

> [!IMPORTANT]
> Project extension changes pass `--approve` to Pi, trusting project files for that command. Use trusted projects only. Read the [pi-browse trust boundary](https://github.com/norepfy/pi-browse#readme) before connecting signed-in Chrome.

Install all four workflow extensions (Pi 1.10+, Chrome 120+, Python 3.8+):

```sh
npx pibuff --package pi-goal pi-browse pi-compact pi-wake
```

Pick a scope, confirm, run `/reload` (or restart Pi), then run `/setup-browse`.

<details>
<summary>CLI examples, paths, and update caveats</summary>

- **Paths:** Skills → `.agents/skills/` or `~/.agents/skills/`. Prompts & extensions → `.pi/` or `~/.pi/agent/` (override: `PI_CODING_AGENT_DIR`).
- **Examples:** `npx pibuff --help` · `npx pibuff --skill transcribe --prompt sharpen` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **Non-TTY:** `update` needs `-y`; installs need `-p`/`--project` or `-g`/`--global`, `-y`, and selectors.
- **Scopes & updates:** `check` is read-only. `update` checks first and lists only available or interrupted updates. Both scan Project and Global unless narrowed with `-p`, `-g`, or selectors.
- **Pinned CLI vs upstream:** Even `--help` refreshes the catalog via Git. Pinning `pibuff` pins the CLI, not resources. On refresh failure, it falls back to cached/bundled catalogs and skips stale prompt updates.
- **Skills & prompts:** Skills use `npx skills`. Prompt updates are opt-in (pass `--prompt` or select interactively to overwrite local copies); bulk `update -y` skips them.
- **Extensions:** Managed by `pi install`/`remove`/`update`. Project actions pass `--approve` (including `update -y`). Pi updates may discard local changes and install dependencies.
- **From source:** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

## Typical workflow

A common way to use `pi-buff` is to start with a goal, let `/goal` drive execution, and pull in the other pieces for discussion, verification, and cross-review as the task unfolds:

<p align="center">
  <img src="assets/workflow.svg" alt="Typical pi-buff workflow: Set GOAL.md, discuss and split with agent-delegation, run /goal, verify with pi-wake and pi-browse, cross-review with Claude and agy before pushing." width="100%">
</p>

### Example: shipping a feature or refactor end to end

1. **Define the goal with [bitter-lesson](skills/bitter-lesson/SKILL.md)**  
   Ask Pi to write or update `GOAL.md` (or split multi-goal repos into `.goals/<topic>.md`). Focus on **outcome**, **firm constraints**, and **observable success** rather than step-by-step plans. For non-trivial decisions, have `claude` and `agy` weigh in first via [agent-delegation](skills/agent-delegation/README.md) (e.g., *"Discuss the approach with Claude and agy first, then have agy draft `GOAL.md`."*). You can also reference reusable gates like [`audit-agent-context.md`](prompts/poteto/audit-agent-context.md) or [`reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md) right inside `GOAL.md`.

2. **Execute with `/goal` ([pi-goal](https://github.com/norepfy/pi-goal))**  
   Kick off the loop with explicit evidence and review gates:

   > `/goal` Work against `GOAL.md`. Align on the plan with Claude first. Implement the change, run benchmarks/tests to show whether it actually improved over baseline, and get independent cross-review from Claude and agy before pushing.

3. **Let the rest of `pi-buff` participate during the run**
   - **Roundtable & cross-review ([agent-delegation](skills/agent-delegation/README.md)):** dispatch `claude`, `agy`, `codex`, or child Pi sessions in Herdr/Tern for design trade-offs, parallel sub-tasks (e.g., code vs. docs/agent context), and independent final review.
   - **Long runs ([pi-wake](https://github.com/norepfy/pi-wake)):** run test suites, evaluations, or async delegations in the background and wake the same session when they finish.
   - **Context continuity ([pi-compact](https://github.com/norepfy/pi-compact)):** take zero-model-call local checkpoints as the session grows while keeping original tool outputs searchable.
   - **Real-world checks ([pi-browse](https://github.com/norepfy/pi-browse), [pi-search](https://github.com/norepfy/pi-search)):** verify UI flows in signed-in Chrome, or pull external docs and PDFs.
   - **Cross-session / cross-device handoff ([pi-peer](https://github.com/norepfy/pi-peer), [agent-link](#agent-link)):** message named local Pi sessions with `pi-peer`, or share temporary deposit-only links across devices with `agent-link`.

4. **Install this workflow bundle**

   ```sh
   npx pibuff --skill bitter-lesson agent-delegation --package pi-goal pi-wake pi-compact pi-browse
   ```

   *(Add `--prompt audit-agent-context reduce-architecture-entropy` if you want the same review gates.)*

## Extensions (9)

Instead of `pibuff` (Git), you can install released packages directly from npm—e.g., `pi install npm:pi-buff-peer` (not all packages are on npm yet; choose one source per package and remove the old one first in its original scope before switching).

| | Extension | Purpose |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | Signed-in Chrome via `/setup-browse` ([trust boundary](https://github.com/norepfy/pi-browse#readme)) |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | Codex limits and resets |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | Local checkpoints and recall (zero model calls) |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | Responsive terminal footer |
| <img src="assets/pi-goal.png" width="36" height="36" alt=""> | [pi-goal](https://github.com/norepfy/pi-goal) | Keep pushing a `/goal`; Esc to stop |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | Feishu / Lark bot (trusted projects only) |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | Named local Pi sessions in one profile |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | Web search, pages, and PDFs (`/setup-search`) |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | Timers and background events (Python 3.8+) |

## Skills (5)

| | Skill | Purpose |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.md) | Delegate in Herdr or Tern (Bun or Node.js 22.19+) |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](#agent-link) | Cross-device deposit inbox ([SKILL.md](skills/agent-link/SKILL.md)) |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/SKILL.md) | Download accessible Bilibili videos as MP4 (Python 3) |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | Test assumptions against project goals |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/SKILL.md) | Cloud ASR via Doubao IME (Python 3 + FFmpeg; uploads audio) |

Single skill: `bunx skills add norepfy/pi-buff --skill transcribe` (or `npx skills ...`).

## agent-link

Temporary deposit-only inbox for sharing files and messages across devices. Each link is just that person's inbox.

Prerequisites: Python 3 and `cloudflared`. Install `agent-link` and `pi-wake` in your terminal under the same scope, then run `/reload` in Pi:

```sh
npx pibuff --skill agent-link --package pi-wake
```

**One-way (no install for Bob):** Alice sends `link start` alone and shares the **full invitation** privately. Bob's AI needs only HTTP access for uploads Bob approves:

> Send Alice my summary and report.pdf using `<alice-link>`.

Deposits only: Bob can't read Alice's inbox, and Alice can't reply through it.

**Two-way (no auto-replies):** Each sends `link start` alone, swaps full invitations privately, and pairs the other's link in each **original** session (6 outbound send/upload calls is an optional cap example, not a file count or default):

- Alice: `Pair with <bob-link> as Bob. Don't send yet. Cap: 6 outbound send/upload calls.`
- Bob: `Pair with <alice-link> as Alice. Don't send yet. Cap: 6 outbound send/upload calls.`

Follow-ups:

- Alice: `Ask Bob his report's main takeaway.`
- Bob: `Ask Alice if she got report.pdf.`
- Bob: `Check Alice's status and new messages.`
- Bob: `Unpair Alice; keep my link and history.`

Labels are local only (not identity or `pi-peer`). Old two-way inboxes aren't supported: stop them with the old version before upgrading, then start fresh.

## Prompts

Slash commands in [`prompts/`](prompts/): `setup-flake.md` (Nix flake + direnv), `tune-pi-context.md` (context limits & codemode), [`khazix/reduce-architecture-entropy.md`](prompts/khazix/reduce-architecture-entropy.md), and [`poteto/`](prompts/poteto/) (`audit-agent-context.md`, `reframe.md`, `sharpen.md`).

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
