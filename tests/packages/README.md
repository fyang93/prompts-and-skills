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

## Local history and paired comparisons

[Evidence and limits for all nine extensions](session-audit.md) · [简体中文](session-audit.zh.md)

Default tests use temporary fixtures. The first command explicitly reads **local history** and emits aggregates only. Supply the Pi session root, a file modification cutoff and a session start split. Adjust the dates for your corpus; writing to an old session can remove it from the sample.

```sh
node tests/packages/session-audit.mjs "$HOME/.pi/agent/sessions" 2026-12-26T13:40Z 2026-12-20T00:00Z
node tests/packages/pi-search/bench/acceptance-summary.mjs tests/packages/pi-search/bench/comparison-shared.jsonl
```

Replay does not execute historical commands, contact websites or call models. No eligible sessions, processing errors or key safety failures produce a nonzero exit. The comparison command takes one experiment per file and pairs by task rather than counting each repeat as new work.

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
