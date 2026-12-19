# prompts-and-skills

Personal collection of agent skills and prompts. Skills follow the [Agent Skills](https://agentskills.io/specification) layout and are discoverable by the [`skills`](https://github.com/vercel-labs/skills) CLI; prompts are reusable Pi prompt templates.

## Skills

- [`bilibili-download`](skills/bilibili-download/SKILL.md) — download accessible Bilibili videos (MP4) with parallel HTTP Range requests.
- [`transcribe`](skills/transcribe/SKILL.md) — transcribe any local audio or video file to text with the Doubao IME streaming ASR provider.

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
ln -s "$PWD/skills/bilibili-download" ~/.agents/skills/bilibili-download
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
│   ├── bilibili-download/
│   │   ├── SKILL.md
│   │   └── scripts/bilibili-download
│   └── transcribe/
│       ├── SKILL.md
│       └── scripts/transcribe
└── tests/
    └── test_transcribe.py
```

Each skill is a directory with a `SKILL.md` and its bundled scripts. `scripts/bilibili-download` and `scripts/transcribe` are executable Python scripts with no third-party Python dependencies.

## Tests

```sh
python3 -m unittest discover -s tests -v
```
