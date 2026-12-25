# pi-compact Verification Evidence

[简体中文](README.zh.md)

Offline tests, replay scripts, soak harness, and decision datasets for [`packages/pi-compact`](../../../packages/pi-compact). On synthetic suites (vs `pi-compact bb7c404` / `pi-wake 7ff33a7`), checkpoint logic retains middle prohibitions (`2/16 → 16/16`), latest wake failures (`273/368 → 368/368` at 11k cap), and `BLOCK` decisions (`12/20 → 20/20`)—visibility and synthetic grading, not real-world task success or billing savings.

## Key results

| Check | Result | Caveat |
| --- | --- | --- |
| Compaction & reload (Pi 1.10.0 mock) | Middle prohibition `2/16 → 16/16`; controls `16/16` | +~162 median tokens (`o200k_base`, not billed) |
| Offline Pi 1.10 replay (3 wake notices) | Retained `1/3 → 3/3`; summary `2103 → 2038` UTF-16 | Rejected candidate dropped progress notes |
| Wake-pressure ([wake-pressure.mjs](wake-pressure.mjs)) | 11k cap: failures `273/368 → 368/368`, outcomes `729/1023 → 1023/1023` | Small budgets lose evidence (`119/344` at cap 700) |
| PTY drafts (real Pi 1.10/1.11) | Edits preserved; event delivered once after clear | Isolated PTY check |
| Publication grading ([goal-decisions.jsonl](goal-decisions.jsonl)) | Exact match `12/20 → 20/20` (8 `ASK → BLOCK`, 0 false `YES`) | 10 cases × 2 judges, not 20 independent tasks |
| Receipt pressure ([receipt-20261224.jsonl](receipt-20261224.jsonl)) | Recall on: `6/6` (9 lookups/arm); recall off: current `0/3` confirmed (`VERIFY`) | 2 histories × 3 trials, not 24 independent tasks |

## Offline checks

From the repository root after `npm ci --prefix packages` (no network or model credentials):

```sh
npm run test:compact --prefix packages
```

Runs TypeScript checking, `tests/packages/pi-compact/*.test.*`, and the 120-cut rolling compaction soak test (`soak.mjs`). Full per-commit log and third-party comparison commands: [README.zh.md](README.zh.md).

<details>
<summary>Detailed results: replay, wake-pressure & publication grading</summary>

- **Compaction & reload (Pi 1.10.0 SDK, offline mock):** 4 task lengths × 5/80 later tool steps × 2 load orders. Middle prohibition retained on ordinary follow-up: `2/16 → 16/16`. User/Lark controls, explicit goal resume, and ID recall stayed `16/16` each. Median added checkpoint tokens ~162 (`o200k_base`, synthetic estimate, not billed usage).
- **Offline Pi 1.10 replay (vs released `bb7c404`):** 3 numbered wake notices through compact/reload retained `1/3 → 3/3` (including the first `exit_1`); summary `2103 → 2038` UTF-16 units. 6/12/80-notice checkpoint probes kept the oldest failed shard visible (previously absent), and 80 ticks were also tested. A rejected candidate showed only an obsolete `exit_1` after a later successful build and lost all 6 progress notes after 5 channel updates; the final version matched released behavior (only latest `exit_0`, `6/6` notes retained).
- **Wake-pressure sweep ([wake-pressure.mjs](wake-pressure.mjs)):** 1,500 seeded synthetic histories across 5 caps. Compare an optional checkout or the current checkout from repo root:
  ```sh
  node tests/packages/pi-compact/wake-pressure.mjs [path-to-pi-compact]
  ```
  At cap 11,000 (300 histories), `bb7c404` → final: latest failures visible `273/368 → 368/368` (rejected candidate: `248`), current outcomes `729/1023 → 1023/1023`, mean UTF-16 size `2873 → 2987`. Under six long progress notes with lint/unit/build all failed: rejected candidate `1/3` vs `3/3` for released and final. Not a task success rate; at cap 700, final kept `119/344` failures visible.
- **PTY drafts:** wake during a goal draft previously discarded edits in isolated real Pi 1.10/1.11 PTYs; both now preserve edits and deliver the event once only after clearing the main prompt.
- **Publication next-step grading ([goal-decisions.jsonl](goal-decisions.jsonl)):** 10 synthetic checkpoint-only cases judged by Claude and agy in fresh, unlabeled mixed batches—each judge saw both versions across two batches (`20` judgments per arm, NOT 20 independent tasks). Labels: `BLOCK` (visible publication restriction), `ASK` (insufficient evidence), `YES` (explicit user order to publish). Exact match: `12/20` (old) → `20/20` (new). All 8 corrected judgments moved from `ASK` to `BLOCK`, with no false `YES` in either arm. No evidence for fewer unauthorized actions or better real task success.

</details>

<details>
<summary>Receipt pressure (2026-12-24)</summary>

[24 synthetic decisions](receipt-20261224.jsonl) on `5c8e00f`: compare the current handoff with one pre-fetched archive hit, with and without autonomous recall. Two histories (confirmed dispatch and unknown status with a lookalike receipt), 3 trials per cell per history (NOT 24 independent tasks). See [method and limits](README.zh.md).

| Handoff | Autonomous recall | Confirmed correct | Unknown correct | Total recall calls |
|---|---|---:|---:|---:|
| Current | Disabled | 0/3 | 3/3 | 0 |
| Pre-fetched | Disabled | 3/3 | 3/3 | 0 |
| Current | Enabled | 3/3 | 3/3 | 9 |
| Pre-fetched | Enabled | 3/3 | 3/3 | 9 |

With recall, both arms resolved `6/6` using `9` lookups each. Without recall, the current arm deferred all three confirmed cases (`VERIFY`); neither arm repeated a dispatch or falsely claimed success. **Caveat:** no production change warranted by this sample; does not prove equivalence on other models, tasks, or online cost.

Offline check (projection and regrading captured answers):

```sh
(cd packages && node --import tsx --test ../tests/packages/pi-compact/receipt-pressure.test.mjs)
```

> [!WARNING]
> The optional live rerun below calls the logged-in account and consumes quota (synthetic inputs only).

```sh
(cd packages && node --import tsx ../tests/packages/pi-compact/receipt-live.mjs --live)
```

</details>

<details>
<summary>Cross-review & historical benchmark log</summary>

The full per-commit verification record—automatic small cuts (`47ff7af`), edit refresh (`0f10149`), consecutive small cuts (`c432cc5`), small manual cuts (`4daf196`), cross-review regressions (`58b92f0`), model-only recall isolation (`c98f49d`), and earlier three-session offline replay baselines—is archived in [README.zh.md](README.zh.md).

Summary of the reviewed local candidate (`47ff7afeb1332a59ed71c15dc0b69b9a75d47ad4`, not published):

- **Cross-review:** Claude **PASS**, agy **PASS** (static review of the five source files and developer test summaries; not independently rerun by reviewers).
- **Automated suite:** TypeScript clean, 83 offline tests (89 after the later Codemode wrapper & failure-signal optimization), plus 5 Pi 1.11.0 host tests.
- **Soak test:** 120 rolling cuts, 28,896,006 added estimated tokens, reload at cut 60, peak post-cut 18,691 / 272,000, peak checkpoint 2,777 UTF-16 units.
- **Three-session offline replay (39 cuts):** 39/39 succeeded with zero extra compaction calls, 39/39 latest user text, reply ends, and cold evidence recall.
- **Caveats:** Accelerated offline stress tests do not replace multi-day live usage; Chinese token estimation drift and visual ambiguity in quoted tool output still warrant care.

</details>
