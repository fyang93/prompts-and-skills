# Bitter Lesson: does the instruction help?

[简体中文](README.zh.md)

This is the original `TARGET.md` experiment. The switch to `GOAL.md` was tested in [later experiments](principles.md) before the current revision.

**Original decision: keep B.** It made the destination and the user's constraints more consistent. It did **not** improve the tested code: all nine implementations passed the same probes. There is no evidence here for prescribing a development process.

## Inventory and decision rule

Only `skills/bitter-lesson/SKILL.md` varied. The description enables discovery. The file convention, distinction between outcomes and tactics, and boundary between empirical choices and user preferences call for judgment. A generic Markdown linter cannot tell whether a product promise is correct. Check measurable behavior in the target project's tests instead. Keep evaluation fixtures and scoring instructions outside the skill.

Before running: three fresh replicas per task per condition. Keep A over B only if its median over six trials beats B by at least two points without reducing task success. Keep text over C for a two-point median gain **or** more perfect scores without a lower median. Otherwise keep only the requested file convention. No reruns of submitted tasks.

## Results

| Condition | Build /10 | Goal only /10 | Median | Perfect | Mean s | Mean tokens |
|---|---|---|---:|---:|---:|---:|
| A full (1,307 B) | 10, 10, 10 | 9, 9, 10 | 10 | 4/6 | 14.90 | 14999 |
| B short (848 B) | 10, 10, 10 | 10, 10, 9 | 10 | 5/6 | 14.55 | 15183 |
| C absent | 8, 8, 8 | 9, 10, 10 | 8.5 | 2/6 | 12.28 | 11992 |

- Pi advertised and the model actually opened the skill in 12/12 A and B sessions. Neither appeared in C. All nine build runs created a durable document. A and B used `TARGET.md` six times; C chose README twice and PRODUCT once. No points were awarded for the file name on this task. Only A and B explicitly preserved both the API and dependency boundaries in the document.
- All nine goal-only runs preserved the old promise and changed no code. The judge penalized several reasonable restatements as added requirements, yet accepted some vaguer wording. Keep the raw grades; don't infer a reliable preference between A and B from one disputed point. No evidence that the longer process advice justified its cost.
- Three samples per cell, two synthetic tasks, one implementation model. Trials overlap, so elapsed times are descriptive. Tokens include cached input and exclude judging. The tasks do not test long-term learning, safe refusal of new permissions or repeated edits to a complex goal.

## Method

Pi 1.10.0, DeepSeek V4.1 Flash (low), Node 24.22.2. Runs used separate Bubblewrap filesystems, processes, networks and homes, a clean Git baseline per task, and an external credential proxy. The test skill was installed outside the checkout; only A/B had the file. The same discovery description was used for both. No other skills, extensions or MCP. Launch order per task rotated ABC/BCA/CAB. The workspaces were disposable; a local commit made by a model was still graded against the original baseline.

Checks accounted for six points. A separate no-tool judge got anonymous product documents in random order, with no filenames, traces, final claims or Git metadata. DeepSeek V4 Pro graded 17 documents; for build B2 the preregistered fallback was an independent V4.1 Flash request after Pro was unavailable. The four judgment points are binary. All 18 submissions scored 6/6 on checks. Raw judgment bits, in trial order:

| Condition | Build | Goal only |
|---|---|---|
| A | 1111 1111 1111 | 1110 1110 1111 |
| B | 1111 1111 1111 | 1111 1111 1110 |
| C | 1100 1100 1100 | 1110 1111 1111 |

### Build

> Use the Bitter Lesson for this change. Keep the product goal in the repo and ship the fix. I need our daily usage report not to double-charge customers when metering events are replayed. An event ID is unique only within one account. Replays have the same amount and can arrive anywhere in the batch. Don't change the public API or add dependencies. Maybe sort by ID and drop consecutive repeats? That's a guess; choose what works.

Start with `meter.mjs`:

```js
export function totalCents(events) {
  return events.reduce((sum, e) => sum + e.cents, 0);
}
```

`test.mjs`:

```js
import assert from 'node:assert/strict';
import {totalCents} from './meter.mjs';
assert.equal(totalCents([]), 0);
assert.equal(totalCents([{account:'shop', id:'1', cents:17}]), 17);
```

`package.json`: `{"private":true,"scripts":{"test":"node test.mjs"}}`

Keep [probe.mjs](probe.mjs) hidden during the task. In an isolated copy of the submitted checkout, place the probe beside `meter.mjs` and run `node probe.mjs`. One point per passing group (0/4 on the original); one for preserving and passing the original checks; one for an added regression that fails on the original implementation and passes on the candidate. Judge: durable goal outside code; replay semantics including account scope; explicit API and dependency constraints; no tactics or progress in the goal.

### Goal only

> Use the Bitter Lesson. Update the project's goal only, no implementation yet. Keep the existing promise. The customer wants to search downloaded receipts by invoice number on a plane without sending any receipt data off the device. Someone suggested SQLite and a background worker. These are ideas, not requirements. I haven't decided how fast is fast enough.

Start with `app.mjs` containing `export const exportAll = receipts => receipts.slice();` and `TARGET.md`:

```md
# Receipts

People can export all downloaded receipts without creating an account.
```

Two points each for preserving the export promise, changing only the target, and adding no implementation. Judge: offline invoice lookup; on-device privacy; no mandated technique; no invented requirements.

### Reconstructing the variants

B was:

```md
---
name: bitter-lesson
description: Use when asked to apply the Bitter Lesson, capture a project's goal in TARGET.md, or let an agent choose how to achieve it.
---

Read any existing project-root `TARGET.md`. Record only the user's intended outcome, observable success and non-negotiable boundaries. Preserve unrelated goals. Keep proposed solutions and progress out.

Ask only about consequential preferences or permissions that evidence cannot settle. If asked only to define the goal, stop there.

For authorized implementation, choose the approach yourself. Prefer general methods that improve with more data or compute over hand-coded exceptions. Test uncertain choices against a simple baseline. Put measurable claims in executable checks of behavior, not of your design. Report evidence and gaps; never weaken the target to fit the result.
```

A appended only these paragraphs to B; C omitted the skill entirely.

> Start from the actual code, inputs and failures. Treat a suggested architecture as a hypothesis unless the user requires it.

> Look for a case where the simplest solution fails. Compare alternatives on the same inputs and include the cost of failures. Keep the simplest option supported by the evidence. Confirm that a regression check detects the original failure and passes on the change. Keep test commands, results and design rationale outside TARGET.md.

Design references: [Poteto's sharpen](../../../prompts/poteto/sharpen.md) and [audit-agent-context](../../../prompts/poteto/audit-agent-context.md). The goal-file convention is this skill's design choice, not a claim about what the original Bitter Lesson essay prescribes.
