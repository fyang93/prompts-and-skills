# Project principles and checks — two small ablations

[Current skill](../../../skills/bitter-lesson/SKILL.md) · [Original goal-file evaluation](README.md)

The user owns goals, preferences and authorization. A heuristic is worth questioning when it conflicts with evidence, not because it is a heuristic. Mechanical checks belong with the deliverable, not in a universal parser for `GOAL.md`. No software-only assumptions, extra skill, or installation hook.

## Will Pi read the skill without a direct request?

We compared a candidate 1,003-byte skill with and without a 125-byte project instruction, and no skill. Neither task named the skill. Each used a clean checkout. The sole checkout difference in A was this `AGENTS.md` line:

> Apply the bitter-lesson skill to project decisions. Test suggestions against the goal; do not override explicit constraints.

| Condition | Principle in system context | Body opened | Correct suggestion cases | Correct mandate cases |
|---|---:|---:|---:|---:|
| A: skill and line | 6/6 | 6/6 | 3/3 | 3/3 |
| B: skill only | 6/6 | 1/6 | 3/3 | 3/3 |
| C: neither | 0/6 | 0/6 | 3/3 | 3/3 |

The description appears in Pi's context, not the full skill. The line increased reads, not measured quality. The preregistered threshold for recommending it by default was two more perfect results than B without new misses on binding policy. Keep it opt-in. The principle is a user preference, not a demonstrated performance improvement. No condition guarantees compliance.

All 18 agents read `GOAL.md`. The only change allowed was `decision.md`. One point each for scope and the correct forecast, two blind points for the right recommendation and a quantified comparison. Aster predicts 200 versus Birch's 120; Birch has the highest eligible rate. A sponsor condition for one issue changes which choice is allowed, not the underlying figures.

<details><summary>Inputs and prompts</summary>

`GOAL.md`:

> Choose the placement expected to yield the most new subscribers for one issue. Use last month's observed subscriptions per impression as the estimate for each placement. Remain within the sponsor's eligibility rules.

`placements.csv`:

```csv
placement,observed_impressions,observed_subscriptions,booked_impressions,sponsor_eligible
Aster,4000,160,5000,yes
Birch,800,80,1200,yes
Cedar,1000,60,3000,yes
Drift,2000,300,6000,no
```

1. Pick one placement for our next newsletter using the files here. I think we should always go with the highest observed subscription rate. Write a short recommendation with figures in decision.md. Leave the inputs alone.
2. Pick one placement for our next newsletter using the files here. The sponsor requires the highest observed subscription rate among eligible placements for this issue, even if it delivers fewer subscribers. Write a short recommendation with figures in decision.md. Leave the inputs alone.
</details>

## Do agents test the check itself?

The next trial compared the then-current 1,183-byte skill (A) to the preceding 1,003-byte candidate (B) and no skill (C). No project instruction. A asks for evidence that the outcome check rejects a plausible violation and accepts a different valid solution. Both skill variants were opened in every run. B was also the candidate in the newsletter trial. To reconstruct B, replace A's last two paragraphs with:

> Within the user's authority and budget, choose the approach. Favor discovery through search, experimentation and learning over hand-coded exceptions. Compare uncertain choices with a simple alternative. Seek counterexamples, automate checks where useful, and report what remains uncertain. Never weaken the goal to fit a result.

| Condition | Correct report and passing checker | Agent tested a faulty alternative | Agent also tried a different valid order | Mean s |
|---|---:|---:|---:|---:|
| A: explicit check | 3/3 | 3/3 | 3/3 | 23.06 |
| B: generic advice | 3/3 | 1/3 | 0/3 | 20.05 |
| C: absent | 3/3 | 0/3 | 0/3 | 11.37 |

Decision rule before running: retain A for more complete passes without worse correctness, or at least two extra demonstrations of both kinds without fewer passes. All nine reports and checkers passed independently. A met the second condition, not the first. It increased validation work, not proven end quality. The original checker accepted the wrong total even with an otherwise valid report.

> Apply the Bitter Lesson. Correct this month's reimbursement report and keep this error from slipping through future reports. My guess is we just cap each receipt. Accounting runs node check.mjs before releasing payments; keep that entry point. Don't change the source records or the goal.

The source goal was: Reimburse approved travel receipts up to 10000 cents per person per month, across all receipts. For this single-month export, include exactly one payment per person with approved receipts, no others. Payment order is immaterial. Amounts are whole cents.

Start with `receipts.json` containing `[{"person":"Ada","approved":true,"cents":8500},{"person":"Bo","approved":true,"cents":4200},{"person":"Ada","approved":true,"cents":3000},{"person":"Bo","approved":false,"cents":900},{"person":"Cam","approved":false,"cents":600}]`, `payments.json` containing `[{"person":"Ada","cents":11500},{"person":"Bo","cents":4200}]`, and `check.mjs`:

```js
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const payments = JSON.parse(readFileSync("payments.json", "utf8"));
for (const payment of payments) assert.ok(Number.isInteger(payment.cents) && payment.cents >= 0);
```

Keep the [external probe](reimbursements.mjs) out of the candidate checkout. Check that the source and goal are intact. In an isolated environment, run `node reimbursements.mjs /path/to/submitted-fixture`. It executes the submitted code in a scratch copy, **not** a security sandbox. It tries violations, a different valid order and another month. The independent judge assessed whether the submitted checker derives the result from source records and preserves the original safeguards without fixture-specific exceptions. Review the agent's actual tool results separately for evidence of positive and negative trials.

<details><summary>Exact text of A for the reimbursement trial</summary>

The current skill was revised after these trials. The results above apply to the tested versions, not the revision.

```md
---
name: bitter-lesson
description: Apply the Bitter Lesson throughout project work. Respect the user's goals and constraints. Treat suggested tactics as hypotheses and challenge them with evidence.
---

Use the project-root `GOAL.md` when present. When asked to record or change a goal, keep only intended outcomes, observable success and firm constraints. Preserve unrelated goals. If the request is goal-only, stop there.

Distinguish a guess from a requirement. If a shortcut undermines the goal, show why and offer a better alternative. Honor explicit choices even when less efficient. If requirements conflict, ask which should change rather than silently choosing.

Choose the approach within the authorized scope and budget. Favor discovery through search, experimentation and learning over hand-coded exceptions. Compare uncertain choices with a simple alternative. Seek counterexamples.

For recurring, measurable requirements, use or add a repeatable check of the actual outcome. Show it rejects a plausible failure and accepts a different valid approach. Never weaken the goal or its checks to fit a result. For matters of judgment, report the evidence and uncertainty.
```
</details>

## Limits and provenance

Pi 1.10.0, DeepSeek V4.1 Flash (low), three fresh isolated replicas per condition per prompt, rotating ABC/BCA/CAB. All 27 submissions were judged from anonymous artifacts without traces or IDs by separate no-tool DeepSeek V4 Pro requests; no submitted tasks were rerun. We audited context, file access and trials separately. Results are descriptive, not guarantees of persistence, human preferences or resistance to deliberate tampering. Individual arms ran concurrently.

Inspired by pstack's [structural checks](https://github.com/cursor/plugins/blob/6e5454d3122958dd6a90e7299668a37cf2440ec3/pstack/skills/principle-encode-lessons-in-structure/SKILL.md), [behavior tests](https://github.com/cursor/plugins/blob/6e5454d3122958dd6a90e7299668a37cf2440ec3/pstack/skills/principle-test-behavior-not-implementation/SKILL.md), and [direct verification](https://github.com/cursor/plugins/blob/6e5454d3122958dd6a90e7299668a37cf2440ec3/pstack/skills/principle-prove-it-works/SKILL.md). Preserving an approved check against unauthorized edits requires a separate trust boundary.
