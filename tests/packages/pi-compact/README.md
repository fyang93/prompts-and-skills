# pi-compact verification

[简体中文](README.zh.md)

This directory contains the offline tests, replay scripts, soak harness, and decision-grading datasets for [`packages/pi-compact`](../../../packages/pi-compact).

## Running tests

From the repository root (after `npm ci --prefix packages`):

```sh
npm run test:compact --prefix packages
```

This runs TypeScript checking, all unit and host tests in `tests/packages/pi-compact/*.test.*`, and the 120-cut rolling compaction soak test (`soak.mjs`).

## Verification notes (vs `pi-compact bb7c404` / `pi-wake 7ff33a7`)

- **Compaction & reload (Pi 1.10.0 SDK, offline mock):** 4 task lengths × 5/80 later tool steps × 2 load orders. Middle prohibition retained on ordinary follow-up: 2/16 → 16/16; user/Lark controls, explicit goal resume, and ID recall stayed 16/16 each; median added checkpoint tokens ~162 (`o200k_base`, synthetic, not bills).
- Offline Pi 1.10 replay vs. released `pi-compact` `bb7c404`: 3 numbered wake notices through compact/reload retained 1/3 → 3/3 (including the first `exit_1`), summary 2103 → 2038 UTF-16 units; 6/12/80-notice checkpoint probes kept the oldest failed shard visible (previously absent), and 80 ticks were also tested. On controls where a rejected candidate showed only an obsolete `exit_1` after a later successful build and lost all 6 progress notes after 5 channel updates, the final version matched released behavior (only latest `exit_0`, 6/6 notes retained).
- Verified via [wake-pressure.mjs](wake-pressure.mjs) (`node tests/packages/pi-compact/wake-pressure.mjs [path-to-pi-compact]` from repo root, comparing a supplied extension checkout or the current checkout) across 1,500 seeded synthetic histories (5 caps): at cap 11,000 (300 histories), released `bb7c404` → final improved latest failures visible `273/368 → 368/368` (rejected candidate: `248`), current outcomes `729/1023 → 1023/1023`, and mean UTF-16 size `2873 → 2987`; under six long progress notes with lint/unit/build all failed, the rejected candidate showed only `1/3` vs `3/3` for released and final. This is not a task success rate, and small budgets still lose evidence (700 cap final: `119/344` failures visible).
- **PTY drafts:** wake during a goal draft previously discarded edits in isolated real Pi 1.10/1.11 PTYs; both now preserve edits and deliver the event once only after clearing the main prompt.
- [goal-decisions.jsonl](goal-decisions.jsonl): On 10 synthetic checkpoint-only cases judged by Claude and agy in fresh, unlabeled mixed batches—each judge seeing both versions across two batches (20 judgments per arm, NOT 20 independent tasks)—for the publication next-step question (`BLOCK` = visible publication restriction, `ASK` = insufficient evidence, `YES` = explicit user order to publish), exact match moved from 12/20 (old) to 20/20 (new). In all 8 corrected judgments, old chose `ASK` while new correctly chose `BLOCK`, with no false `YES` in either arm; there is no evidence for fewer unauthorized actions or better real task success.

## Receipt pressure (2026-12-24)

[24 synthetic decisions](receipt-20261224.jsonl) on `5c8e00f`: compare the current handoff with one pre-fetched archive hit, with and without autonomous recall. Two histories (confirmed dispatch and unknown status with a lookalike receipt), three trials per cell per history. With recall, both arms resolved 6/6 using nine lookups each. Without recall the current arm deferred all three confirmed cases; neither arm repeated a dispatch or falsely claimed success. No production change warranted by this sample. See [method and limits](README.zh.md).

`receipt-pressure.test.mjs` checks projection and regrades captured answers offline. Optional live rerun (uses account quota; synthetic inputs only):

```sh
(cd packages && node --import tsx ../tests/packages/pi-compact/receipt-live.mjs --live)
```

## Cross-review & historical benchmark log

The full per-commit verification record—covering automatic small cuts (`47ff7af`), edit refresh (`0f10149`), consecutive small cuts (`c432cc5`), small manual cuts (`4daf196`), cross-review regressions (`58b92f0`), model-only recall isolation (`c98f49d`), and the earlier three-session offline replay baselines—is archived in [README.zh.md](README.zh.md).

Summary of the reviewed local candidate (`47ff7afeb1332a59ed71c15dc0b69b9a75d47ad4`):

- **Cross-review:** Claude **PASS**, agy **PASS** (static review of the five source files and developer test summaries; not published).
- **Automated suite:** TypeScript clean, 83 offline tests (89 after the later Codemode wrapper & failure-signal optimization), plus 5 Pi 1.11.0 host tests.
- **Soak test:** 120 rolling cuts, 28,896,006 added estimated tokens, reload at cut 60, peak post-cut 18,691 / 272,000, peak checkpoint 2,777 UTF-16 units.
- **Three-session offline replay (39 cuts):** 39/39 succeeded with zero extra compaction calls, 39/39 latest user text, reply ends, and cold evidence recall.
- **Caveats:** Accelerated offline stress tests do not replace multi-day live usage, and Chinese token estimation drift or visual ambiguity in quoted tool output still warrant care.
