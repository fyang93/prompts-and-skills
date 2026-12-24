# pi-compact verification

[简体中文](README.zh.md)

This directory contains the offline tests, replay scripts, soak harness, and decision-grading datasets for [`packages/pi-compact`](../../../packages/pi-compact).

## Running tests

From the repository root (after `npm ci --prefix packages`):

```sh
npm run test:compact --prefix packages
```

This runs TypeScript checking, all unit and host tests in `tests/packages/pi-compact/*.test.*`, and the 120-cut rolling compaction soak test (`soak.mjs`).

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
