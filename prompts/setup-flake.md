---
description: Set up a Nix flake dev environment (flake.nix + .envrc) from packages/environment the user specifies
argument-hint: "<packages or environment description>"
---
Set up a Nix development environment for the current project: create/update `flake.nix` and `.envrc`.

Environment and packages specified by me: ${@:-<none provided>}

## Rules

- Do not guess what tools or language runtime I need, and do not add packages based only on files in the repo.
- If I did not specify the environment/packages (or a requirement is ambiguous), ask me concisely what tools, runtimes, or packages to include — then wait for my answer before writing files.
- You may translate the packages I name into the right Nix package names or flake inputs (e.g. `rust-overlay`, `nodePackages.pnpm`) and ask me only if there is a meaningful choice to make.
- If `flake.nix` or `.envrc` already exists, read it and make minimal changes instead of overwriting working setup.

## 1. Write `flake.nix`

Use this conventional generic shape unless the project already uses something else:

- `nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable"`.
- `flake-utils.lib.eachDefaultSystem` exposing `devShells.default` via `pkgs.mkShell` (keep `devShell` as an alias if you like).
- Put the packages I specified into `nativeBuildInputs` / `buildInputs` (prefer `nativeBuildInputs`; split where it matters). Add extra flake inputs only when needed by what I asked for.
- Add a short `shellHook` only if it is useful for my request (e.g. printing versions or environment variables I asked for). Keep the file valid Nix with 2-space indentation.

## 2. Write `.envrc`

- Content: `use flake` (direnv with nix-direnv). If an `.envrc` exists, preserve unrelated lines.
- Ensure `.direnv/` is listed in `.gitignore` (append only if missing).

## 3. Verify

- In a Git repo, make sure new flake inputs are tracked before checking them. Ask before using `git add -N` on new files.
- Run `nix flake check --no-build` (or `nix flake show`) to catch evaluation errors.
- Test the shell non-interactively, e.g. `nix develop --command bash -lc 'echo $PATH'`, and confirm the tools I asked for are available and runnable. If `flake.nix` already existed and defines a `shellHook`, show it and ask before running `nix develop`.
- If `direnv` is available: run `direnv allow` only when `.envrc` was newly created and contains only `use flake`; if `.envrc` already existed, show its full contents and ask before running `direnv allow`.
- Fix any errors before finishing; report what was created/changed and which tools are available in the shell.
