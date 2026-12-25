# pi-search agent benchmark

[简体中文](README.zh.md)

Five web-research tasks in isolated Pi CLI sessions (2 runs/task). Fixed `pi-search` (`95c981b`) scored **10/10** at **2,568** tokens/success (**50.9%** below `pi-web-search-lite` 0.16.0, **63.8%** below `pi-web-access` 0.49.0)—directional only, not a general speed or cost guarantee.

## Results

Full records: [results.jsonl](results.jsonl) (`node bench/summary.mjs bench/results.jsonl`). Answers and citations were manually reviewed.

| Arm | Success | Total tokens | Tokens / success | Model turns | Tool calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| `pi-search` (original, `8acd2df`) | 8/10 | 33,741 | 4,218 | 24 | 14 |
| `pi-web-search-lite` 0.16.0 | 10/10 | 52,280 | 5,228 | 20 | 12 |
| `pi-web-access` 0.49.0 | 10/10 | 70,852 | 7,085 | 30 | 21 |
| `pi-search` (fixed, `95c981b`) | 10/10 | 25,676 | 2,568 | 20 | 12 |

**Caveats:**
- **Separate runs:** Original (`8acd2df`) ran alongside both baselines; fixed (`95c981b`) ran later in 10 fresh sessions without replacing original failures. Pre-checks/debugging excluded. No speed claim.
- **8/10 → 10/10 cause:** `gh --comments` omits the original post when piped; switching to JSON fetches both (`node bench/github.mjs`). Other shifts reflect tool choice and live search variance.
- **Task skew:** **76%** of net savings vs Lite came from `itertools` (answer near top). Excluding it: **21,331** (`pi-search` fixed), **27,734** (Lite), **45,484** (Web Access). On Chinese MDN, `pi-search` used **~26% more** than Lite.
- **Scope:** 5 anonymous-search tasks; does not cover paid APIs, long sessions, or tail-of-document lookup.

## Reproduce

> [!WARNING]
> Uses local Pi auth and `gh` login; consumes real model and search credits. Only load trusted packages.

From the repository root:

```sh
npm ci --prefix packages
cd tests/packages/pi-search
dir=$(mktemp -d)
(cd "$dir" && npm pack pi-web-search-lite@0.16.0 --ignore-scripts --silent | xargs tar xf)
node agent-bench.mjs "$dir/package" ~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js 2 > runs.jsonl
node bench/summary.mjs runs.jsonl
```

<details>
<summary>Protocol & accounting details</summary>

- **Isolation:** Each task starts a fresh Pi CLI with isolated cwd, config, and session, mounting only the extension under test and no built-in tools.
- **Runtime:** Pi 1.11.0, default `openai-codex/gpt-6-luna`, `low`. Override with `BENCH_MODEL`, and filter arms or tasks with `ARM` and `TASK`. Each task/round runs three arms concurrently. Timeout: 60s; prompt caps tool calls at 5, and runs stop if a 7th model turn still requests a tool.
- **Search setup:** Uses Keenable anonymous search. Lite does not support anonymous calls, so only the Keenable endpoint and headers are patched in the temporary copy—original tools, parameters, and body formatting stay intact. The other two arms use native anonymous endpoints directly. All arms enable only HTTP body fetching and GitHub handling (no remote extraction or search fallback). Web Access keeps its default tool activation policy. Live web results and model behavior may drift.
- **Scoring:** Tasks and initial filters live in [agent-bench.mjs](../agent-bench.mjs). Runs must call a network tool and pass fact/source checks; verify answer semantics and links manually rather than relying on regex alone. Archived JSONL keeps answers and tool summaries, not full transcripts or credentials.
- **Token accounting:** Sum of Pi `usage.totalTokens` across all model turns (includes cache hits, input, output, and tool definitions; does not double-count `cacheRead`), divided by successes. Failures and retries remain in the numerator. Differs from API billing and tool-output-only size comparisons. Per-task figures are means per attempt.

</details>
