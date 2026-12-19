# my-skills

Personal agent skills repository, following the [Agent Skills](https://agentskills.io/specification) layout and discoverable by the [`skills`](https://github.com/vercel-labs/skills) CLI.

## Skills

- [`bilibili-download`](skills/bilibili-download/SKILL.md) — download accessible Bilibili videos (MP4) with parallel HTTP Range requests.
- [`transcribe`](skills/transcribe/SKILL.md) — transcribe any local audio or video file to text with the Doubao IME streaming ASR provider.

## Install from GitHub

After pushing this repository to GitHub, the standard `skills/` layout is discovered automatically; no registry or manifest is required.

```sh
# List skills available in the repository
npx skills add <owner>/my-skills --list

# Install into the current project (all skills)
npx skills add <owner>/my-skills --skill '*' --agent '*' -y

# Install globally for the current user
npx skills add <owner>/my-skills -g --skill '*' --agent '*' -y

# Install only one skill
npx skills add <owner>/my-skills --skill transcribe -g -y

# Same via bun
bunx skills add <owner>/my-skills --skill '*' -g -y
```

Replace `<owner>/my-skills` with the GitHub `owner/repo` (for example `fyang93/my-skills`). You can also install directly from a local checkout:

```sh
npx skills add ./my-skills --list
npx skills add ./my-skills --skill '*' -g -y
```

For agents that read `~/.agents/skills/` directly (including Pi), you can symlink the skill directories instead:

```sh
ln -s "$PWD/skills/bilibili-download" ~/.agents/skills/bilibili-download
ln -s "$PWD/skills/transcribe" ~/.agents/skills/transcribe
```

For a single project, put the same symlinks under `.agents/skills/`.

## Repository layout

```text
my-skills/
├── README.md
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
