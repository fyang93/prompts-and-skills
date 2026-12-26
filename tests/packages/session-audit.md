# Acceptance review of nine extensions · 2026-12-26

[简体中文](session-audit.zh.md) · [Reproduce](README.md#local-history-and-paired-comparisons) · [Project goals](../../GOAL.md)

**Change the evaluation before tuning the products.** Past reports already separated scenarios, counted failures and used holdouts in places. But removing one question or task family reverses some results. That demonstrates sensitivity to sample mix, not proof of algorithmic overfitting. Only the parent repository's evaluation changed, not the extensions, instructions or versions. Base `c6c191e`, Node 26.12.1, workspace Pi 1.10.0.

Type checking passed. The extension suites passed 767 Node checks, 122 compact checks plus the soak, 15 isolated Chrome checks and 62 Python/PTY checks. The last suite also passed with installed Pi 1.12.0. These are regression checks, not independent tasks.

## Decisions

| Extension | Evidence | Decision |
| --- | --- | --- |
| [pi-search](pi-search/bench/) | [Shared-source comparison](pi-search/bench/comparison.md): 10 tasks × 2 rounds. Tokens per success fell 72.6% vs Lite and 62.7% vs Access. Leaving one task out still saved 68.8–74.4% and 55.0–67.3%. Success was +5 percentage points vs each, with task bootstrap ranges [0, 15] and [−10, 20]. | Token savings on these tasks are credible, general non-inferiority is not established. [Read limits](pi-search/bench/choice.md) saved 14.31% vs the previous version but cost 25.96% more without RFC 9110. [Duel B](pi-search/bench/duel.md) vs Lite went from 27/28 vs 24/28 to 23/24 vs 24/24 without two PDFs. Keep strata separate; reused tasks cannot decide defaults alone. |
| [pi-browse](pi-browse/bench/) | [Earlier instruction experiment](pi-browse/bench/RESULTS.md): both 9/9, lean → guided total tokens 191,679 → 184,013. Without continuous work, still including idle, 57,670 → 58,120. Only 27 sessions produced 753 observed calls; one contributed 333, and 60 calls were marked as errors overall. | No blanket efficiency claim. Compare final states on more signed-in sites at equal budgets, separating censoring and anti-abuse interference. [Earlier validation](pi-browse/bench/VALIDATION.md) also saw round reversals. All 15 isolated Chrome checks passed; no daily tabs or live submissions. |
| [pi-compact](pi-compact/) | 627 of 641 rebuilt checkpoints contained the last archived user text. In 37 of those it still appeared after hiding its source. All 263 selected receipts were readable by ID, only 234 from a first-page literal prefix. | A substring is not proof of provenance, authority or correct action. Prioritize independent interleaved tasks, repeated prefixes and corrections rather than tuning excerpt weights. |
| [pi-goal](pi-goal/evaluation.md) | 37 starts in 10 sessions, 30 segments with later user inputs. After simulated full archival with a 128k window, explicit resume included the goal and user texts in order 37/37. The old matched comparison had only three deliverables and one blocked task. | Resumption is not delivery. Add independent open-ended tasks and grade artifacts, false positives, premature stops, nudges and cost per delivery, not the completion marker. |
| pi-wake | 352 wake inputs across 32 sessions, maximum 211 in one session. 573 keys in 321 keyed batches, no within-session duplicates; 31 unkeyed. | Reconstructed batches and turn states in disposable queues: 321 acknowledgements, no old batch started a model turn, one fresh control did. Received history cannot measure missed events; keep crash, draft and dialog probes. |
| [pi-peer](pi-peer/evaluation.md) | Just two inbound batches in two sessions from one directory. Both rendered intact when expanded, ignoring layout whitespace. | Insufficient to estimate language routing. Keep 3+2 batching, anonymous replies, alias contention, restart and offline tests. |
| pi-lark | One separate older chat sequence, replayed in order using substituted bodies, current input envelopes and mock local IPC. Of 22 inputs, 19 normal final replies appeared once, one aborted and two failed. No test markers from 127 thinking blocks or 97 tool results reached the output. | Evidence of forwarding isolation on this sequence only. Group grants, revocations, personal identity, file delivery and live platform permissions need separate checks. No real bot was connected. |
| pi-codex | Of 169,571 assistant records, 154,374 used the target Responses paths. No acceleration under Standard or on unrelated paths. Fast / Ultrafast matched 154,372 / 68,364 recorded model and provider combinations, counting repeats. | Local gating, not entitlement, charges or measured speed. No balance lookup, redemption or speed change. Account isolation, sync and throttling remain simulated. |
| pi-footer | Reflowed actual paths, titles, usage and last model for 4,838 sessions at 512 → 20/44/80/132 → 512 columns. No overflow or lost content vs wide rendering, ignoring whitespace. | No width tuning indicated. This does not verify billing or every terminal font. PTY resize tested separately. |

## Population and method

[Offline audit](session-audit.mjs): regular JSONL files one directory below the Pi session root, modified before 2026-12-26 13:40 UTC. V3 sessions with no parent, working directories below home, a selected first user/chat/goal input containing text and an assistant record on the active branch. Directories are not necessarily independent projects, and root sessions may be automated. Nothing was uploaded; no source text, queries, paths, IDs or signatures are archived. Files modified later can leave the cohort.

- 4,838 sessions, 174 directories, 2,492 sessions from the largest. Assistant records per session: median 16, p95 111, maximum 3,743. Keeping the earliest session per NFKC/whitespace-normalized first input leaves 4,287. This can merge different tasks and miss near-duplicates.
- Split deduplicated sessions at 00:00 UTC on Dec 20. New directories must also be absent from all earlier sessions. These are **sensitivity analyses, not unseen external holdouts**. Web observations are recorded nested calls in unedited results; 1,425 nested logs were marked incomplete. Missing calls are not zeros.
- 411 searches across 64 sessions tested original query inputs against injected offline failure/success providers, not answer quality. Of 732 page reads in 87 sessions, 93 were marked errors (12.7% pooled, 14.7% session mean). Of 176 PDF-like paths, 172 came from the largest directory. Excluding it leaves 4/229. Paths do not establish MIME type. One already-failed read and one already-failed browser call lacked a required URL and tab respectively. No recorded action was executed.
- The [search summary](pi-search/bench/acceptance-summary.mjs) matches all arms by task and round, rejecting missing/duplicate attempts and mixed models or profiles. Review takes precedence, costs include failures. Average repeats within each task, then weight tasks equally. Resample paired task IDs with replacement 10,000 times with a fixed seed; report the 2.5–97.5 percentiles and leave-one-task-out range. Undefined ratios or constant bootstrap samples give no interval. This cannot fix sparse tasks, related sites, repeated selection or unmetered censored costs. These are historical rescoring results, not fresh paid-model trials.

## Compaction: capacity, visibility and decisions

Rebuild the then-current branch at each recorded boundary with today's 11,000-character ceiling. Score the last archived user text, not the retained tail. This does not rerun the historical trigger. Probe the first eligible archived, unedited adjacent single call/result pair per session. Take an early line of the result, supply its first 32 characters, and look for the target ID and all 64 evidence characters in the same hit. Ineligible sessions do not enter the receipt denominator.

| Cohort | Sessions | With cuts | Verbatim / cuts | Session mean | First page |
| --- | ---: | ---: | ---: | ---: | ---: |
| All | 4,838 | 269 | 627/641 | 97.99% | 234/263 |
| Deduplicated | 4,287 | 240 | 538/552 | 97.75% | 213/239 |
| Largest directory out, before deduplication | 2,346 | 91 | 230/230 | 100% | 76/91 |
| Early, deduplicated | 2,824 | 131 | 294/299 | 99.69% | 115/131 |
| Late, deduplicated | 1,463 | 109 | 244/253 | 95.41% | 98/108 |
| Late, new directories, deduplicated | 647 | 32 | 91/91 | 100% | 24/32 |

- Five misses exceeded the whole budget. Nine had all lines present but not the exact continuous text. The negative control still matched 37 times after hiding the source. This indicates other occurrences, not proven loss of the original. All 262 actual hidden IDs returned the same response as an unknown ID.
- 263/263 receipts readable by ID, both IDs visible on trace. Pages 2–10 found 25 more than page one; one additional diagnostic reached page 18. Three had repeated prefixes inside the same receipt: the first snippet found the entry but not the full evidence. Not a measure of autonomous model lookup.
- 120-cut stress test with restart at 60: median estimated tokens after the first/last 20 cuts 17,029 → 17,032; maximum 18,691. Separately, eight long branches from different directories (descending file size, one per directory) supplied message roles, pairing and approximate sizes only. At 77 common trigger positions, pi-compact / Blackhole 0.6.0 (observer off) / Demand 0.2.0 (mock warm-up) completed 77/77, 77/77, 62/77 cuts; cold probes 77/77, 77/77, 62/62; median post-trigger size 21,915, 21,293, 16,839. Demand skipped 15. **Shape replay cannot grade semantics or rank products.**
- [Historical model results](pi-compact/cross-20261223.jsonl) rescored offline: the then-candidate scored 9/9 on separate tasks, 0/3 directly on one mixed history and 3/3 with lookup. Not current-version model trials. Queue and chat replays above were separate one-off isolated probes, not part of the general script.

```sh
node tests/packages/pi-compact/score-cross.mjs tests/packages/pi-compact/cross-20261223.jsonl
# Trusted local baselines only. --shape passes synthetic inputs, not an OS sandbox. Omitting it passes the original file.
node tests/packages/pi-compact/compare.mjs --shape --accept "$base" /path/to/{a,b,c}.jsonl
```

`--accept` now rejects repeated session IDs, requires user and cold evidence probes per session, and checks the 95% visibility threshold both pooled and equally weighted by session. Previously distinct paths and pooled totals could let a long branch hide shorter regressions. This gate applies only to that comparison, not all metrics.
