# Extension tests & benchmarks

[简体中文](README.zh.md)

Verification commands for the `pi-buff` extensions under `tests/packages/`. Most suites run offline with mocks or temporary profiles; online benchmarks are excluded from default runs because they may spend credits.

## Local verification

Initialize submodules first, then run from the repository root (Node.js 22.19+, npm):

```sh
npm ci --prefix packages
npm run typecheck --prefix packages
npm test --prefix packages
```

- `packages/` is a private npm workspace whose tests under `tests/packages/` import submodule source directly. `npm ci --prefix packages` links `packages/node_modules` to `tests/packages/node_modules` for Node and TypeScript resolution.
- Run one suite: `npm run test:search --prefix packages` (also `test:browse`, `test:codex`, `test:lark`, `test:compact`).
- Python tests for `pi-footer` and `pi-wake`: `python3 -m unittest discover -s tests`.
- Feishu/Lark tests use mocked events, `herdr`, and workers—they never contact real accounts or models.

## Package-specific checks & benchmarks

- **[pi-browse](pi-browse/bench/)** ([native messaging](pi-browse/native.md)): `npm run test:chrome --prefix packages` runs in an isolated temporary Chrome profile and requires an executable `google-chrome` or `CHROME`.
- **[pi-search](pi-search/bench/)**: `python3 tests/packages/pi-search/bench/menu.py` requires Pi, a Unix PTY, and submodule history including `c4ed9d5`.

## Optional online output-length check

> [!NOTE]
> Sends five public queries to Keenable. Compares rendered output length only—not task success rate or total cost.

From `tests/packages/pi-search`:

```sh
node bench.mjs | uv run --with tiktoken python -c 'import json,sys,tiktoken; e=tiktoken.get_encoding("o200k_base"); print([(len(e.encode(a)),len(e.encode(b))) for a,b in json.load(sys.stdin)])'
```

Renders identical Keenable results in both Lite 0.16.0 format and this extension's format.
