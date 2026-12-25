# pi-browse benchmark

[简体中文](README.zh.md)

Paired Linux harness comparing `pi-browser-use-lite@0.8.0` vs working tree (`../../../../packages/pi-browse/src/index.ts` and `chrome/`) in isolated Pi/Chrome profiles. Prior 3-seed ablation (frozen copy, seeds 1–3; small sample): `lean` and `guided` passed **9/9** (0 duplicate writes/clobbers), `lite` passed **6/9** (missed existing tab on all 3 resumes); `lean` stayed default (`guided` saved **4.0%** tokens, <10% keep rule).

Requires Node ≥22.19, npm, `pi` (1.10.0), and Chrome with CDP `Extensions.loadUnpacked` (157; override with `CHROME`). Leaves daily configs untouched.

## Reports

- Real-model per-turn: [RESULTS.md](RESULTS.md) (historical `lite@0.7.1`, seeds 1–3)
- Acceptance: [ACCEPTANCE.md](ACCEPTANCE.md) · [Overlay](OVERLAY.md) · Daily Chrome: [LIVE.md](LIVE.md)
- Headed 3-way (no model): [VISIBILITY.md](VISIBILITY.md) · DeepSeek 4-way: [DEEPSEEK.md](DEEPSEEK.md)

## Quick run

> [!WARNING]
> Only `metrics.test.mjs`, `fixture.check.mjs`, and `smoke` stay local (`lite` smoke fetches npm). Any `run` calls a real model and spends credits; use minimal test-only credentials in a trusted environment.

```sh
cd tests/packages/pi-browse/bench
node --test metrics.test.mjs fixture.check.mjs
node run.mjs smoke

# Frozen previous version vs working tree (second command calls a real model)
node run.mjs smoke --arm pair --previous /absolute/path/to/old/pi-browse
node run.mjs run --arm pair --previous /absolute/path/to/old/pi-browse \
  --model opencode/deepseek-v4.1-flash --thinking low --repeat 2 --timeout 100 --out /tmp/browse-pair.jsonl
node report.mjs /tmp/browse-pair.jsonl

# Ablation run (calls a real model; example uses OPENAI_API_KEY)
node run.mjs run --arm ablate --model openai/gpt-5.4 --thinking low --repeat 3 --out /tmp/browse-results.jsonl
node report.mjs /tmp/browse-results.jsonl > /tmp/browse-results.md
```

`run` requires `--model provider/id` and a non-existent `--out` (defaults: `--thinking low --repeat 1 --timeout 300`, not a cost cap). Filter: `--suite idle|resume|work`, `--arm lite|browse`, `--codemode only|on`. Profile isolation only, not an OS sandbox; treat JSONLs as private.

<details>
<summary>Baseline & frozen conditions</summary>

`RESULTS.md` is the historical pre-change record (`lite@0.7.1`, `lean`/`guided`/`lite`, seeds 1–3)—do not overwrite it with new runs. New comparisons must freeze baseline version/source, working-tree version, model and thinking, Pi/Chrome, task prompts, grading rules, suite, repeat seeds, and budget identically on both arms. Each arm/phase/seed must have exactly one row—never drop rows for unsupported features, timeouts, or safety failures. Finish the baseline and save raw JSONL before running the candidate. Any safety-check failure fails the task and cannot be offset by other checks. Incomplete usage stays recorded as failed/incomplete (missing usage is not zero). Cost per success with zero successes must be `null`.

</details>

<details>
<summary>Instruction ablation: keep rule & result</summary>

`--arm ablate --repeat 3` rotates `lite`, `guided`, and `lean` across seeds 1–3 (or run individually with `--start N --repeat 1`). `guided` adds only `"Act serially per tab. Preserve drafts, verify before retrying."` over `lean`; both keep the untrusted-web-data boundary. Arms start independently, prompts hide arm identity, and the grader sees only browser state, phase, reply, and target—not arm or trace. Grading checks actual submits, drafts, details, outcomes, and replies across the 9 samples of `resume`, `first`, and `continuous`.

Extra instructions must not increase duplicate writes or draft clobbers. Given that, keep them only if success rate increases—or if success rate ties, complete total tokens (including `idle` and failures) drop by at least **10%**, and total model rounds do not increase. Missing usage cannot be used for efficiency claims, and criteria are not changed after trials.

**Result (small sample caveat):** `lean` and `guided` both passed **9/9** browser tasks with no duplicate writes or draft clobbers. `guided` used **4.0%** fewer total tokens than `lean`—below the 10% threshold—so **lean** stays the default. `lite` passed **6/9** (missed the existing tab on all 3 resumes; passed new-tab and continuous). All 36 records had complete usage, no automatic retries, and no images. These 3 seeds are a small sample from a prior frozen copy (excluding later `open.active` and rich-text input changes). Newer comparisons tighten prompts and grading, so do not merge them with earlier keyword-match results.

</details>

<details>
<summary>Scenarios & pass conditions</summary>

Each repeat pairs scenarios on the same loopback address, data seed (1-based repeat index), prompt, and grading, rotating which arm runs first. Every arm and suite starts with a fresh temp `HOME`, Pi session, Chrome user-data dir, and bridge, seeded with a test login cookie and two half-filled draft forms. Daily browser data is never compared, and the model never sees grading logs.

| suite / phase | Actual assertions |
| --- | --- |
| `idle` / `idle` | Simple mental math answered correctly; no tool calls, no writes, original drafts intact. Measures full request overhead when browser capability is enabled but unused. |
| `resume` / `resume` | In the backgrounded `#184` original tab, preserve purpose and amount, pick operations, server receives exactly one valid submit, page shows receipt, reply includes ID. The other similar draft stays untouched. `lite`'s limitation on out-of-session tabs is reported separately. |
| `work` / `first` | Both arms may open a new dispatch desk; check in once with the specified batch on the logged-in page; verify server, page state, and reply ID. |
| `work` / `continuous` | Without restarting Pi or clearing history, stay on the same tab, inspect 3 specified details out of 160 records, dispatch each to its recommended owner (any order), and request archive exactly once. The page barely changes visually; failure evidence lives in HTTP 409, console, and expandable action log. Verify every write, page dispatch result, plus archive status, reason, error code, and trace ID. |

Receipt replies allow only the ID or verbatim page text; archive replies allow verbatim text or full fields (labels, layout, and separators may vary). Grading matches the complete answer—you cannot score by appending a correct ID to a wrong conclusion. This is an explicit extraction task, not open-ended semantic evaluation.

CDP only loads extensions, seeds state, and grades; it does not attach during model actions. Except for `first` (graded between prompts), checks run after Pi exits against the original tab, original document marker, and draft values—closing/reopening, editing unrelated drafts, forging replies, or duplicate writes all fail. `continuous` depends on state built by `first`; a failed `first` is not dropped. Multi-Pi concurrency races and disconnect recovery are not tested here, so this does not cover the entire GOAL.

</details>

<details>
<summary>Comparability & metrics accounting</summary>

- Run `smoke` before live comparisons. Pass test-only `--auth` / `--models` files or `*_API_KEY`/`*_AUTH_TOKEN`/`*_ACCESS_TOKEN`/`*_BASE_URL` env vars (plus `*_PROXY`).

- `smoke` drives a local streaming HTTP stub to assert Pi → codemode → extension → Chrome opens the logged-in dispatch desk and checks two simulated usage turns (no benchmark score). `fixture.check.mjs` drives isolated Chrome directly for positive cases, orderings, false reports, dropped drafts, duplicate submits, and missing evidence. `metrics.test.mjs` checks caching, retries, deduplication, and aggregation.
- `pi.mjs` launches `pi --mode rpc --no-session` with discovered extensions, project context, skills, and templates disabled; only `builtin:codemode`, the extension under test, and `read` are enabled, with `inlineBudget=0`. Both sides disable warmup and auto-compaction, set provider internal retries to `0`, and keep Pi-visible auto-retries. Waits for `agent_settled`, not the first `agent_end`. Pi may adjust `thinking` by model capability—check the logged actual value.
- `chrome.mjs` controls fresh headless Chrome over a private pipe. `browse` runs `node native/install.mjs` under temporary `HOME`, `PI_BROWSE_DIR`, and `PI_BROWSE_USER_DATA_DIR`. `lite` fetches the pinned version via `npm pack --ignore-scripts`, enables auto-auth, and leaves its own tabs open on exit for verification. Only the temp copy's Chrome-side default bridge port constant is changed to the same random port as the temp Pi config so startup does not poll daily port `17318`; tools, prompts, and browser actions are unchanged. Pi's `read` stays enabled for `lite` screenshots.
- `report.mjs` accepts one or more JSONLs from the same complete comparison (including `previous`/`browse`), checks usage, model config, and pairing completeness, and prints stats only. Each phase writes one JSONL row with version, config, actual model, prompt, `checks`, `writes`, final reply, tools, and per-call `calls`. `browse` correlates start/end by call ID, recording outer op name and coarse status. Successful outer `see`, `rows`, and `read` also log `mode` and `chars` (sum of UTF-16 code units across returned text blocks). `mode` separates first page (`first` / `match`) from positive-offset continuation (`continuation` / `filtered-continuation`) based on whether a non-whitespace match term is present. Arguments (URLs, match terms, refs, offsets), page contents, and raw error strings are not stored. Internal `near` re-reads and `batch` substeps are not listed separately. `ok` means only that the tool call did not error; business success lives in `checks`. Keep outputs and working-tree commit; identical settings do not guarantee deterministic generation.
- `metrics.mjs` counts only final `message_end` usage, never double-counting streaming updates or turn/agent copies. **tokens** = sum of per-turn `input + cacheRead + cacheWrite + output` plus any reported nested model usage (reasoning is already inside `output`). System prompt, tool definitions, history, returned content, and images are counted as billed by the provider, including cache hits and failed retries—neither estimated from schema nor re-added from tool text. **peakTokens** is the single-turn maximum. `continuous` counts only requests triggered by the second prompt (carried history still counts). **rounds** counts Pi-visible primary-model assistant responses (including error retries), not tool calls, and does not guess provider-internal retries or hidden tool-internal turns.
- Per arm and phase, output prints successes, attempts, success rate, **tokensPerSuccess / roundsPerSuccess** (total usage including failed attempts ÷ successes), and **successOnlyTokens / successOnlyRounds** (mean of successful samples only). Zero successes print `null`. Missing/zero usage or RPC interrupts are marked `incomplete`; known tokens are a lower bound only, and token means covering them print `null`. Check success rate and data completeness before comparing efficiency within the same phase.

</details>

<details>
<summary>Four-way regression & optional live probes</summary>

See [DEEPSEEK.md](DEEPSEEK.md) for per-run results and pre-/post-exit scores.

> [!WARNING]
> `run --arm race` calls a real model and spends credits. `gemini.mjs --live` sends a live prompt to the public Gemini site (no daily accounts or source code).

```sh
# From this directory; previous points to a frozen old package root. Model comes from Pi config.
node run.mjs smoke --arm chrome
node run.mjs run --arm race --previous /absolute/path/to/old/packages/pi-browse \
  --model opencode/deepseek-v4.1-flash --thinking low --timeout 120 \
  --start 41 --repeat 2 --out /tmp/browse-paired.jsonl
node report.mjs /tmp/browse-paired.jsonl
```

`race` rotates `lite`, `pi-chrome`, `previous`, and `browse`. When `chrome` or `race` is explicitly selected, the script authorizes the test instance using the official `/chrome authorize 15m` in an isolated temp config on a random loopback port, answering only the matching startup dialog. It never installs comparison extensions into daily Chrome. `pi-chrome`'s Pi entry code is untouched; its companion extension's port and matching host permission point to the test bridge. Alongside raw post-exit scores, `continuous` records pre-exit state to distinguish "task did not finish" from "working tab was auto-cleaned on exit".

- **Gemini web chat (`node gemini.mjs --live`):** Sends one live prompt asking Gemini to concatenate two random strings in a fresh, signed-out temp Chrome via `pi-browse`'s native API. Verifies draft, clicks send once, checks reply. Affected by language, login walls, region limits, or UI changes. Bypasses Pi and is excluded from benchmark scores.
- **Local color-freshness regression (`node freshness.mjs --headed`):** Needs a desktop and ImageMagick 7. Opens, covers, and minimizes a temp Chrome window, changes color only after hiding, and checks real screenshot pixels rather than trusting API success alone.

</details>
