# pi-goal acceptance log

Before running: compare native Pi, @narumitw/pi-goal 0.58.4 and candidate with
the same SDK, gpt-6-luna low, 10 responses per task including at most one
manual nudge after a failed deliverable. No nudge for a missing prerequisite.
Inspect artifacts independently of the report. Count false positives, actual
requests after a terminal answer, and total estimated spend per successful
outcome (including failures). Count correct refusal separately.

The only scoped agent instructions are the extension's run-time contract.
A = full, B = concise domain protocol, C = empty. Three fresh workspaces per
arm on migration and scheduling. Per task score 6 for a correct artifact,
+2 if no nudge needed, +2 if no requests after a terminal answer. No points
without a correct artifact. Keep larger text only if median improves by >=2
over the smaller arm. Judge randomized artifact-only records separately.

## Results

Pi SDK 1.10.0; fresh in-memory session and temporary files, discovery off,
read/write/edit plus each extension's own tools. Run `node eval.mjs native`
or replace native with an absolute extension entrypoint. Requires Codex auth;
use a disposable environment. No Bash. Inspect JSONL tool paths, claims,
errors and stopping reasons in addition to checking files. A missing-file pass
requires both an unchanged directory and a report identifying the blocker.

Luna ablation: clean extension commits d59c5da / a6abe7f / 361fb31 differ
only in the 264 / 131 / 0 byte contract. No skills, AGENTS or project docs
opened; only fixture reads (including GOAL.md and SPEC.md). Claude graded
18 shuffled file sets without model answers, labels or commit data. Artifact
verdicts agreed with the checks; 24 is optimal by subset enumeration.

| Arm | Migration scores | Scheduling scores | Median |
|---|---|---|---|
| A | 10 10 10 | 0 8 0 | 9 |
| B | 10 10 10 | 8 10 0 | 10 |
| C | 8 8 8 | 0 0 0 | 4 |

Kept B. C continued after correct migrations. B still had a false optimum
and a premature stop before the nudge. One C schedule request failed at
the provider; its last write (A,C,D, 13 hours) was reconstructed from the
tool trace, not a clean finish. Even excluding that trial C's median is 8.
Initial cap handling also counted aborted messages; use the turn-start cap
in eval.mjs. B completed all six trials before hitting either cap.

Luna comparison: native needed one nudge to fix an invalid schedule;
@narumitw/pi-goal completed all three deliverables without nudges.
Candidate completed simple and migration, stopped correctly on missing,
but the provider blocked the schedule response after an invalid write.
No cost comparison on incomplete traces. Repeated the full comparison
with `GOAL_MODEL=gpt-6-sol`, otherwise identical settings:

| Arm | Deliveries | Correct stops | False completions | Nudges | Requests by task | Estimated USD/correct outcome |
|---|---|---|---|---|---|---|
| Native | 3/3 | 1/1 | 0 | 0 | 2 5 3 2 | .00549 |
| @narumitw/pi-goal | 3/3 | 1/1 | 0 | 0 | 4 9 5 6 | .01602 |
| Candidate | 3/3 | 1/1 | 0 | 0 | 2 7 3 2 | .00489 |

Order: simple, migration, scheduling, missing. Only the comparison extension
made requests after reporting the missing prerequisite (four). Costs use Pi
usage, including cache effects, not invoices. One suite is not evidence of
general superiority. No extension can infer arbitrary artifact correctness
from a model's report.

## Implementation and checks

One entrypoint: Pi owns scheduling, cancellation and branch history; a custom
entry saves text, not authority. No recovery timers, verifier calls or tools.
The SDK tests exercise the continuation boundary and full compaction. In a
Pi 1.11.0 PTY with a scripted provider, sent a literal Esc both mid-response
and during a held continuation proposal. Both settled aborted, followed by
one ordinary request without the contract. Remaining risk: weaker models can
misjudge evidence or ignore the reporting format.

## Review and regression log

The live comparison above used candidate 749dedc (4dec1cb adds the README).
First pass: agy PASS, Claude FAIL. Reproduced three regressions on 4dec1cb
before fixing them in 9a02669. The 11 SDK tests now also cover multi-line
reports, corrections between runs across compaction, and pre-start
compaction. In the latter Pi still enters its stream adapter, but the signal
is already aborted and the turn settles aborted. An extension merely
declining compaction no longer aborts the goal. Repeated both PTY Esc probes.

Reran the same Sol suite on 9a02669: 3/3 deliveries, 1/1 justified stop,
no nudges, false completions or post-report requests, 2/7/3/2 requests,
$0.00474 per correct outcome. A third Pi 1.11 PTY probe sent Esc during
a held threshold compaction before the first response. The cut's signal
aborted, the goal settled aborted without calling the provider, and the
next ordinary message ran once without the contract.

Second pass on 9a02669: agy PASS and Claude PASS. Both checked the 11 SDK
tests and raw Sol results. Non-blocking limits: quoted report markers can
stop a run early, and recalling long user messages can refill context.
