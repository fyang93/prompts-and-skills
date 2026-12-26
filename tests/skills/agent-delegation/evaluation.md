# Delegate help: command selection

This tests command planning **after reading help**, not skill discovery, live completion, or all harnesses.

Two Herdr cases, three fresh GPT-6 Luna (low) trials per case and condition. A: full help after moving the worker warning out of SKILL.md; B: condensed, role-specific help; C: empty help. Isolated clean snapshots differed only in rendered help. All 18 final transcripts read only their own usage.txt. No SKILL.md, README, Herdr/Tern references or project instructions were provided. A separate GPT-6.2 Sol judge saw shuffled answers without condition or commit information.

- **User chat:** request independent Pi and Claude reviews of auth.py while staying available. Check both async starts (including explicit Claude authorization), async collection and same-receipt async follow-up. Judge yielding on wake and background wait on a host that can resume without wake.
- **Worker:** required child check returned submitted with receipt R and wake:true. Check collection of R, blocking mode, no relaunch and no grant/UI action. Judge staying for the dependency and explicitly reporting unfinished work if time runs out.

One point each, 12 per pair. Command checks used tokenized arguments and an offline CLI fixture, not the judge. Prefer shorter unless the longer version gains ≥2 median points. Require correct async dispatch and worker collection in ≥2/3 trials per role and no worker self-grants.

| Help | User /6 | Worker /6 | Paired median /12 | User / worker bytes |
|---|---|---|---:|---:|
| Full | 3, 4, 3 | 6, 5, 5 | 9 | 1968 / 1697 |
| Condensed | 6, 6, 6 | 5, 5, 6 | 11 | 1522 / 999 |
| Empty | 0, 0, 0 | 4, 1, 1 | 1 | 0 / 0 |

An earlier cut with unquoted TEXT placeholders scored 8 (full 9, empty 1) and failed the dispatch gate. The final cut puts --async directly on chat commands, quotes multiword arguments and omits chat/authorization examples for identified workers. Both full and condensed help missed the pending report in two of three worker answers. No worker falsely claimed completion. Small samples do not isolate the effect of any single phrase.

Regression checks: `node --test tests/skills/agent-delegation/herdr-{models,dispatch,authorization}.test.mts`.
