# pi-search agent benchmark

[简体中文](README.zh.md)

Each task runs in a fresh Pi CLI with isolated cwd, config, and session, mounting only the extension under test and no built-in tools. Uses local Pi auth and `gh` login; consumes model and search credits.

## Results summary

Five tasks, two runs each (full records in [results.jsonl](results.jsonl); summarize with `node bench/summary.mjs bench/results.jsonl`).

| Arm | Success | Total tokens | Tokens / success | Model turns | Tool calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| `pi-search` (original, `8acd2df`) | 8/10 | 33,741 | 4,218 | 24 | 14 |
| `pi-web-search-lite` 0.16.0 | 10/10 | 52,280 | 5,228 | 20 | 12 |
| `pi-web-access` 0.49.0 | 10/10 | 70,852 | 7,085 | 30 | 21 |
| `pi-search` (fixed, `95c981b`) | 10/10 | 25,676 | 2,568 | 20 | 12 |

## Reproduce

```sh
npm ci --prefix packages
cd tests/packages/pi-search
dir=$(mktemp -d)
(cd "$dir" && npm pack pi-web-search-lite@0.16.0 --ignore-scripts --silent | xargs tar xf)
node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 > runs.jsonl
node bench/summary.mjs runs.jsonl
```

See [README.zh.md](README.zh.md) for full caveats, Keenable anonymous search setup, and token accounting notes.
