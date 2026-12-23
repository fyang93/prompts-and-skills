# Extension development & verification

[简体中文](README.zh.md)

Initialize submodules first, then run commands from the repository root. Python tests for `pi-flex-footer` and `pi-wake` are discovered by `python3 -m unittest discover -s tests`. Other extensions are verified through the `packages/` workspace (Node.js 22.19+, npm):

```sh
npm ci --prefix packages
npm run typecheck --prefix packages
npm test --prefix packages
```

`packages/` is a private npm workspace in the root repo whose tests under `tests/packages/` import submodule source directly; `npm ci --prefix packages` links `packages/node_modules` to `tests/packages/node_modules` for Node and TypeScript resolution. Run a single suite with `npm run test:search --prefix packages` (also `test:browse`, `test:plan`, `test:lark`, `test:compact`). Feishu/Lark tests use mocked events, `herdr`, and workers—they never contact real accounts or models.

- [pi-browse](pi-browse/bench/): [native messaging](pi-browse/native.md). `npm run test:chrome --prefix packages` runs in an isolated temporary Chrome profile and requires an executable `google-chrome` or `CHROME`.
- [pi-search](pi-search/bench/): `python3 tests/packages/pi-search/bench/menu.py` requires Pi, a Unix PTY, and submodule history including `c4ed9d5`. Online benchmarks may spend credits and are excluded from default tests.

Optional command inside `tests/packages/pi-search`:

```sh
node bench.mjs | uv run --with tiktoken python -c 'import json,sys,tiktoken; e=tiktoken.get_encoding("o200k_base"); print([(len(e.encode(a)),len(e.encode(b))) for a,b in json.load(sys.stdin)])'
```

This sends five public queries to Keenable and renders identical results in both Lite 0.16.0 format and this extension's format. It compares output length only—not task success rate or total cost.
