# agent-kit

Standalone [Agent Skills](https://agentskills.io/specification), Pi prompt templates, and independently installable Pi packages. Choose the resource you need; there is no all-in-one package.

## Skills

Use the [skills CLI](https://github.com/vercel-labs/skills) to list or install standalone skills. Replace `bunx` with `npx` if you prefer Node.js.

```sh
bunx skills add fyang93/agent-kit --list
bunx skills add fyang93/agent-kit --skill transcribe
bunx skills add fyang93/agent-kit --skill bitter-lesson -g
```

The default scope is the current project; `-g` installs for the current user. Use `--skill '*'` for all standalone skills. From a local checkout, replace `fyang93/agent-kit` with its path. This does **not** install Pi extensions.

- [`agent-link`](skills/agent-link/SKILL.md) — open a reusable temporary link between AIs on different machines to send messages and files, using a Cloudflare Quick Tunnel (no account or domain). Type `link start` to ask the AI for one forwardable invitation. This is a standard skill, not a Pi extension. For hosting in Pi, [install pi-wake too](#install-agent-link-in-pi).
- [`bitter-lesson`](skills/bitter-lesson/SKILL.md) — record project goals, challenge assumptions and verify outcomes. See the [evaluation](tests/bitter-lesson/principles.md).
- [`bilibili-download`](skills/bilibili-download/SKILL.md) — download accessible Bilibili videos (MP4) with parallel HTTP Range requests.
- [`herdr-delegation`](skills/herdr-delegation/SKILL.md) — delegate tasks in separate Herdr panes and verify replies from native sessions. Defaults to Pi. See [setup and usage](skills/herdr-delegation/README.md).
- [`transcribe`](skills/transcribe/SKILL.md) — transcribe any local audio or video file to text with the Doubao IME streaming ASR provider.

### Bitter Lesson

In Pi, for example:

```text
/skill:bitter-lesson Record this goal only: people can search invoices offline without sending data off-device.
/skill:bitter-lesson Review our outreach plan against GOAL.md. Test whether the highest response rate means the most signups.
```

A rule of thumb is a proposal, not a veto or a command. If the figures contradict it, show the alternative. If it is binding, respect it and explain the tradeoff. Keep the outcome and constraints in `GOAL.md`; put repeatable checks in the project where the result is produced. A passing check only covers what it tests.

Pi advertises the principle in the skill description. Installation alone doesn't force the body to load. For a standing project instruction, add this line to the project's `AGENTS.md` after installing the skill:

> Apply the bitter-lesson skill to project decisions. Test suggestions against the goal; do not override explicit constraints.

This is guidance, not enforcement. For a hard release condition, run the check at the release boundary and require independent approval to weaken it.

## Pi packages

Each directory under [`packages/`](packages/) is a separate Pi package with its own manifest, version and bundled resources. Install the package directory, not the repository root.

- [`pi-wake`](packages/pi-wake/) — wake the originating Pi session for timers and background events. Includes the extension, its companion skill and CLI.
- [`pi-flex-footer`](packages/pi-flex-footer/) — automatically show the active model alongside usage stats on wide terminals and on its own line on narrow terminals.

From a trusted checkout, run just the command for the package you want to install for the current user:

```sh
pi install "$PWD/packages/pi-flex-footer"
pi install "$PWD/packages/pi-wake"
```

For a single project, run `pi install --local /absolute/path/to/agent-kit/packages/<name>` from that project, replacing `<name>` with the package directory name. Keep the checkout available: Pi loads local packages in place. Restart Pi or run `/reload` after installation. See the [pi-flex-footer](packages/pi-flex-footer/README.md) or [pi-wake](packages/pi-wake/README.md) README for usage and the planned npm install command.

## Prompts

Reusable Pi prompt templates live in [`prompts/`](prompts/), exposed as slash commands in this repository via [`.pi/settings.json`](.pi/settings.json) (loaded by Pi after project trust is granted).

- [`setup-flake`](prompts/setup-flake.md) — `/setup-flake <packages or environment>`: configure `flake.nix` and `.envrc` with the packages/tools you specify.
- [`reduce-architecture-entropy`](prompts/reduce-architecture-entropy.md) — `/reduce-architecture-entropy`: systematically reduce architectural entropy through safe, verifiable refactoring.

Authored by poteto ([`prompts/poteto/`](prompts/poteto/)):

- [`sharpen`](prompts/poteto/sharpen.md) — `/sharpen <task>`: make a task deeper rather than bigger, then rewrite the prompt.
- [`reframe`](prompts/poteto/reframe.md) — `/reframe <description>`: teach expert terms for what you are building and rewrite the description.
- [`audit-agent-context`](prompts/poteto/audit-agent-context.md) — `/audit-agent-context`: move agent-facing prose into code, types, lints, and tests, then measure what text earns its context.

Add a template by creating `prompts/<name>.md` (or under a subdirectory such as `prompts/poteto/`) with `description` / `argument-hint` frontmatter, then run `/reload` in an active Pi session. Pi's own `.pi/prompts/` directory only loads direct `.md` children, which is why this repo points project settings at `../prompts` as an explicit directory (scanned recursively). Avoid a `README.md` inside `prompts/` so it is not loaded as a command.

## Install agent-link in Pi

Install the standalone **agent-link skill** and the **pi-wake package** at the same scope. From the target project, set `repo` to a trusted checkout and choose one scope:

```sh
repo=/absolute/path/to/agent-kit

# Current project
bunx skills add "$repo" --skill agent-link -a pi
pi install --local "$repo/packages/pi-wake"

# OR current user
bunx skills add "$repo" --skill agent-link -a pi -g
pi install "$repo/packages/pi-wake"
```

This repo already declares both in [`.pi/settings.json`](.pi/settings.json) for development. Restart Pi or run `/reload`, then type `link start`. If pi-wake isn't active in that Pi session, hosting reports `needs_pi_wake` before starting a tunnel. It never changes settings automatically.

Guests use HTTP only. Standalone CLI and other hosts can transfer without Pi. For asynchronous delivery they can consume sanitized receipts from `${XDG_CACHE_HOME:-~/.cache}/pi-wake/inbox/<session>/`; set `PI_WAKE_SESSION_ID` for routing or override with `AGENT_LINK_SESSION_ID`.

## Repository layout

```text
skills/<name>/                    Standalone SKILL.md and optional scripts
prompts/                          Pi prompt templates
packages/<name>/                  One independently installable Pi package
  package.json                    npm metadata and Pi resource paths
  extensions/                     Pi extension entry points, if any
  skills/<name>/                  Companion skills, if any
.pi/settings.json                 Local development resources
tests/                            Unit and integration tests
```

Keep standalone skills in `skills/` so the skills CLI can discover them. Keep skills that require an extension inside its package, without a second copy in `skills/`. To develop a new package here, add its directory to `packages` in [`.pi/settings.json`](.pi/settings.json).

The agent-link, bilibili-download, pi-wake and transcribe scripts use the Python standard library. Herdr delegation runs TypeScript with Bun or, if Bun is absent, Node.js 22.19+.

## Tests

```sh
python3 -m unittest discover -s tests -v
```
