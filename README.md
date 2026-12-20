# prompts-and-skills

Personal collection of agent skills and prompts. Skills follow the [Agent Skills](https://agentskills.io/specification) layout and are discoverable by the [`skills`](https://github.com/vercel-labs/skills) CLI; prompts are reusable Pi prompt templates.

## Skills

- [`agent-link`](skills/agent-link/SKILL.md) — open a reusable temporary link between AIs on different machines to chat and exchange files, with stop/resume lifecycle and idle/absolute expiry. See [setup](skills/agent-link/references/setup.md) when no Cloudflare hostname is configured yet.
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

## Prompts

Reusable Pi prompt templates live in [`prompts/`](prompts/), exposed as slash commands in this repository via [`.pi/settings.json`](.pi/settings.json) (loaded by Pi after project trust is granted).

- [`setup-flake`](prompts/setup-flake.md) — `/setup-flake <packages or environment>`: configure `flake.nix` and `.envrc` with the packages/tools you specify.
- [`reduce-architecture-entropy`](prompts/reduce-architecture-entropy.md) — `/reduce-architecture-entropy`: systematically reduce architectural entropy through safe, verifiable refactoring.

Authored by poteto ([`prompts/poteto/`](prompts/poteto/)):

- [`sharpen`](prompts/poteto/sharpen.md) — `/sharpen <task>`: make a task deeper rather than bigger, then rewrite the prompt.
- [`reframe`](prompts/poteto/reframe.md) — `/reframe <description>`: teach expert terms for what you are building and rewrite the description.
- [`audit-agent-context`](prompts/poteto/audit-agent-context.md) — `/audit-agent-context`: move agent-facing prose into code, types, lints, and tests, then measure what text earns its context.

Add a template by creating `prompts/<name>.md` (or under a subdirectory such as `prompts/poteto/`) with `description` / `argument-hint` frontmatter, then run `/reload` in an active Pi session. Pi's own `.pi/prompts/` directory only loads direct `.md` children, which is why this repo points project settings at `../prompts` as an explicit directory (scanned recursively). Avoid a `README.md` inside `prompts/` so it is not loaded as a command.

## Install from GitHub

After pushing this repository to GitHub, the standard `skills/` layout is discovered automatically; no registry or manifest is required.

```sh
# List skills available in the repository
npx skills add <owner>/prompts-and-skills --list

# Install into the current project (all skills)
npx skills add <owner>/prompts-and-skills --skill '*' --agent '*' -y

# Install globally for the current user
npx skills add <owner>/prompts-and-skills -g --skill '*' --agent '*' -y

# Install only one skill
npx skills add <owner>/prompts-and-skills --skill transcribe -g -y

# Same via bun
bunx skills add <owner>/prompts-and-skills --skill '*' -g -y
```

Replace `<owner>/prompts-and-skills` with the GitHub `owner/repo` (for example `fyang93/prompts-and-skills`). You can also install directly from a local checkout:

```sh
npx skills add ./prompts-and-skills --list
npx skills add ./prompts-and-skills --skill '*' -g -y
```

For agents that read `~/.agents/skills/` directly (including Pi), you can symlink the skill directories instead:

```sh
ln -s "$PWD/skills/agent-link" ~/.agents/skills/agent-link
ln -s "$PWD/skills/bitter-lesson" ~/.agents/skills/bitter-lesson
ln -s "$PWD/skills/bilibili-download" ~/.agents/skills/bilibili-download
ln -s "$PWD/skills/herdr-delegation" ~/.agents/skills/herdr-delegation
ln -s "$PWD/skills/transcribe" ~/.agents/skills/transcribe
```

For a single project, put the same symlinks under `.agents/skills/`.

## Repository layout

```text
prompts-and-skills/
├── README.md
├── .pi/
│   └── settings.json
├── prompts/
│   ├── reduce-architecture-entropy.md
│   ├── setup-flake.md
│   └── poteto/
│       ├── audit-agent-context.md
│       ├── reframe.md
│       └── sharpen.md
├── skills/
│   ├── agent-link/
│   │   ├── SKILL.md
│   │   ├── references/setup.md
│   │   └── scripts/agent-link
│   ├── bitter-lesson/
│   │   └── SKILL.md
│   ├── bilibili-download/
│   │   ├── SKILL.md
│   │   └── scripts/bilibili-download
│   ├── herdr-delegation/
│   │   ├── SKILL.md
│   │   ├── README.md
│   │   ├── references/
│   │   └── scripts/
│   └── transcribe/
│       ├── SKILL.md
│       └── scripts/transcribe
└── tests/
    ├── bitter-lesson/
    ├── test_agent_link.py
    ├── test_bilibili_download.py
    └── test_transcribe.py
```

Each skill is a directory with a `SKILL.md` and optional bundled scripts. `scripts/agent-link`, `scripts/bilibili-download` and `scripts/transcribe` are executable Python scripts with no third-party Python dependencies. `herdr-delegation` runs TypeScript with Bun or, if Bun is absent, Node.js 22.19+.

## Tests

```sh
python3 -m unittest discover -s tests -v
```
