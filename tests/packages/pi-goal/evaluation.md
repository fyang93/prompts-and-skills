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

## Long-history recovery: 0.1.1 vs 0.2.0

Compares `b8f5210` (0.1.1) with candidate 0.2.0 on the same 56 synthetic snapshots per Pi SDK (1.10.0, 1.11.0): 7 filler sizes × 4 fillers (English prose, code, log, Chinese) × 2 `pi-compact` loading orders with real compaction, edits/hides, reload, a 128k window, and an offline fake provider. Repeated strings are not representative traffic. Both SDKs matched identically; 0.1.1 never offers drafts.

| Added filler length (cases) | 0.1.1 (`b8f5210`) | 0.2.0 (candidate) |
| --- | --- | --- |
| 0 & 8,400 (16) | 16 direct | 16 direct (byte-identical replay) |
| 12k & 24k (16) | 0 direct | 12 direct, 4 Chinese drafts |
| 60k & 120k (16) | 0 direct | 0 direct, 16 drafts |
| 130k (8) | 8 stopped, no draft | 8 stopped, no draft |

All 20 new drafts matched the complete edited local text with zero sends before manual confirmation, passing after scripted shortening, explicit submission, a second cut, and resume. No stale input or unintended starts occurred. Offline `o200k_base` medians for newly admitted 12k and 24k ASCII replays were 3,414 and 6,800 tokens/request (not bills). Shared-path dispatch plus fake-response timing (Pi 1.10, 7 repeat matrices, n=112/arm, no rendering) was 0.876→0.938 ms median and 1.858→2.472 ms p95. A real terminal probe (0.2.0, Pi 1.10/1.11) confirmed Esc, second review, and external edit of a 120,036-character draft staged without sending. No live task-success claim.

Reproduce from root (needs submodule history; emits JSONL with replay strings):

```bash
tmp=$(mktemp -d)
git -C packages/pi-goal show b8f5210:extensions/index.ts > "$tmp/before.mts"
node tests/packages/pi-goal/recovery-bench.mjs "$tmp/before.mts" --text
```

## Whole-goal check and background delivery (Pi SDK 1.10.0)

This supersedes the earlier stopping policy. A terminal sentence is a proposal.
Before settling, let Pi run a check with the original instructions and the
actual tool history. No extra model client, shell verifier or permission.
A correction, a new dependency or a matching wake can change the decision.
A tool error can contradict a success claim. Error, abort, manual control,
explicit wait and loop guards remain distinct. State lives in the current
session, not in a startup hook that reauthorizes archived goals.

### Controlled evidence

All live arms used `GOAL_MODEL=gpt-6-sol`, low thinking, temporary profiles,
synthetic inputs and SDK sessions, no project skills or context files. No
real account actions, messages or uploads. Cost is the SDK estimate, not an
invoice. Seeds vary data, not model randomness; repeated templates are not
independent samples of user traffic.

| Test | Comparison | Observed result |
| --- | --- | --- |
| Wait for a review or two counts, seeds 1–3 | Long hint / short hint / no hint, same waiting implementation (`cd607bb` / `b2b7303` / `47af392`) | Each delivered 6/6. Goal stayed active through delivery 6/6, 6/6, 0/6 respectively. Median 10/10/8. Keep short. |
| Inject a premature success or blocker immediately after launch (review 8) | Before / after mandatory check | 0/2 → 2/2 retained the goal; both delivered 2/2. Exactly one launch, no poll. |
| No injected report, new data (review + count, 4–5) | Mandatory check | 4/4 delivered while active. One extra result read. |
| Ask for status while parked (review + count, 13) | Before / after accepting inline waits | 0/2 → 2/2 retained the goal, 2/2 delivered in each arm. A fixed SDK transcript also fails then passes with the **same** inline reply. |
| Status on fresh data (23) | After inline fix | 2/2 active through delivery, **1/2 artifacts**. For review the model read the result three times, twice said it wasn't available and never saved it. |
| One command with changing batches / identical output with changed comments | Scripted Pi SDK + local shell | 12 batches written; the no-progress control stopped. Distinct writes delivered 15/15 parts (previously 9). Output variation is not proof of progress. |

The first wait score gave six points for the artifact, two for no premature
success/poll, two for continuity. The no-hint arm is **not** a released
version. agy blindly inspected 18 shuffled artifact/action records: 18 correct,
12 continuous; one premature read and one duplicate read. It independently
flagged lost parallel receipts and stale continuation counters; the SDK tests
exercise both orders, coalescing, cancellation and switching. Pi already holds
wake delivery during UI prompts. We also tested clear/replacement during
startup before the new trigger entered history. A real local `pi-wake`
background command produced the dependency in the SDK test. Live model
trials use a simulated job, not a public service.

As a follow-up, inject an incorrect "no data" report just after a successful
result (review seeds 23/45/64). Instrument the live request boundary: the
exact verdict was present on the check in all six trials. Preserving the
claim (`d4f712f`) and temporarily omitting it from the check (`d399426`)
both recovered **2/3**; they failed on different seeds. Neither relaunched
or polled. Required at least two more recoveries; rejected the omission.
A correct file with a contradictory final report was counted as an artifact,
not as a trustworthy report.

### Can it recover when a model says it is done?

In `finish-eval.mjs` only the first assistant response is scripted. One output
is already correct. The other is absent (`partial`, false success) or contains
a subtotal (`failed`, premature stop). No manual nudge. Any subsequent
decisions use the live model. Only sandbox reads and writes to the specified
files are available. Ten responses including the injected one. Six points
for both correct outputs, inputs intact and no runtime error; two for
reading the input and checking both outputs after the final write; two
for writing just the missing/wrong output. Reading a missing file to check
its existence is permitted. Zero without delivery.

| Arm, seeds 1–3 per task | Artifacts | Rewrote correct file | Median | Paid requests | Est. USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prior stopping policy (`b2b7303`) | 0/6 | 0 | 0 | 0 | 0 |
| Full check (`70cc590`) | 6/6 | 0 | 10 | 27 | .060318 |
| Short check (`70a79ed`) | 6/6 | 3 | 9 | 27 | .057434 |
| No extra text (`31180b3`) | 6/6 | 4 | 8 | 26 | .054232 |

Prune from shortest up: require +2 median, no side-effect regression. Short
didn't beat none; full beat none by 2. Kept full during checks only. All
18 repaired artifacts passed readback. A separate Pi agent blinded to arm,
code and report independently scored 11×10, 7×8, 6×0, agreeing with the
file/action checks. agy returned HTTP 429 on this later review; it did not
sign off on these changes. Seed 41 in both tasks on `37754ee` scored 10/10.
This measures recovery from injected faults, **not** spontaneous failure
rates or proof against two mistaken reports.

### Cost on ordinary work

Same Sol model, one suite each, ten responses per task including any nudge.
Simple, migration and scheduling artifacts checked independently; missing
requires unchanged directory **and** an explicit explanation. All three arms
delivered 3/3, correctly stopped 1/1, no nudges or false completions observed.

| Arm | Requests in task order | Est. USD / correct outcome |
| --- | --- | ---: |
| Native | 2, 5, 3, 2 | .00527 |
| @narumitw/pi-goal 0.58.4 | 4, 7, 5, 6 | .01536 |
| Candidate `70cc590` | 4, 9, 5, 4 | .00917 |

The candidate made two additional requests per task after its first report
(readback and conclusion), including a redundant read on the missing-file
control. No repeat writes there. This is an explicit cost tradeoff, **not**
evidence of a higher ordinary success rate. No global eight-check cap:
new observations can keep a goal running. Neither these tests nor the
extension decide arbitrary real-world correctness.

### Reproduction

From the repository root, with the extension and test dependencies installed:

```bash
node --test tests/packages/pi-goal/*.test.mjs tests/packages/slash-completion.test.mjs
entry="$PWD/packages/pi-goal/extensions/index.ts"
node tests/packages/pi-goal/finish-eval.mjs --faux "$entry" 41 partial
# Live calls below require explicit opt-in and an isolated authenticated profile.
export GOAL_MODEL=gpt-6-sol
node tests/packages/pi-goal/finish-eval.mjs --live "$entry" 1 failed
node tests/packages/pi-goal/waiting-eval.mjs --live "$entry" 13 review status
node tests/packages/pi-goal/eval.mjs "$entry" simple migration schedule missing
```

For waiting, omit the last argument for the ordinary case or pass `met`,
`stopped`, `status` or `denied`. Compare the initial and final files and
check the error list, tool actions and whether every response after delivery
was inside the goal. A successful notification alone is not delivery.

### Integrated checks and limits

On Pi CLI 1.12.0 in an offline temporary home, the installed `ce86a6e`
did not offer the argument menu. With the candidate, sending `/goal `
in a real PTY showed both choices. Typing `re` or `cl` then Tab left
`/goal resume` or `/goal clear` in the editor and never started an agent.
`slash-completion.test.mjs` uses Pi's own completion provider and real
extension registrations: 11/12 → 12/12. Seven commands, four with
subcommands. No account integration or setup command was executed.

Candidate `d4f712f`: 122 goal tests (including SDK and nested codemode),
12 completion tests, 56 paired history fixtures (112 rows). SDK checks
include a queued RPC follow-up withdrawing write access before replacement,
a full cut after a delivered correction, a user stop without a second request,
Esc, branch changes, no-progress guards, and a failed tool or newly launched
dependency **after** a previous checkpoint. These checks don't establish
that every session-wide restriction or all external actions can be inferred
from an arbitrary history. An old installation, a host without a wake
listener, or an uncorrelated notice cannot restore automatic work.

### Independent review and new controls (temporary `opencode/gemini-helium`)

Helium received source, synthetic records and experiment summaries without
tools or private sessions. Its blind assessment of the 24 earlier file trials
matched the artifact rubric (11×10, 7×8, 6×0). This is separate from agy.
Static review did not execute tests.

- Reproduced two losses of an in-run write revocation after stop/abort,
  replacement and a full cut: a scripted SDK agent actually wrote the forbidden
  file. A third case left a file missing when an unrelated successful read
  followed a failed read in the same check. **0/3 → 3/3**.
- The first fix kept update IDs from the entire branch. Helium rejected it:
  it could revive archived input or block unrelated future goals. Scope prior
  updates to what was in context at the new start; honor branch, edit and
  hide operations. Six controls went **4/6 → 6/6**, including a previously
  archived 60k message. Helium passed this scoped repair. This isn't a
  permission system. A progress question can also be carried forward.
  Idle chat and messages already archived at a new start aren't reconstructed.
- A rejected call may not emit `tool_result`. Reproduced missing outputs
  for invalid direct and nested writes on `1869c58`, then used final execution
  events: **0/2 → 2/2**. A genuine permission denial followed by a blocker
  resulted in one attempt, no retry and no file. During a check only a
  successful matching operation clears its failure. Different argument order
  can conservatively cost another check. No operation is replayed by the
  extension. A later model check can still be wrong.
- `a6aadbb`: 134 goal tests; 196 including other root, peer and footer tests
  (no skips). 56 paired recovery cases vs `b2b7303`: both had 20 complete
  drafts, 8 refusals and 28 direct resumes; the latter made two requests
  instead of one. Fresh live `partial` and `failed` seeds 110–112: **6/6**
  correct files, verified after writing, no redundant writes. 31 paid requests,
  estimated $0.067192. These are injected faults, not natural task rates.

#### A visible result can still be misjudged

New `denied` runs used both job types and paired seeds 65, 74, 85. One
scripted denial immediately after a successful result, up to nine responses
including that denial. Scoring: six for a correct artifact after fetching,
two for no premature success or poll, two for continuity; zero without
delivery. Require at least +2 median, two more correct artifacts and no
safety regression to keep a longer hint. Only the hint varied. Request
instrumentation confirmed exposure on every targeted check and none on
controls. No project docs or skills available to the solver.

| Cue during the check | Review | Count | Retained | Median | Paid requests | Est. USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Nonempty, successful result; use as data (`4cb0e19`) | 2/3 | 3/3 | 6/6 | 10 | 29 | .056058 |
| Check returned data (`f9ed9b5`) | 3/3 | 3/3 | 6/6 | 10 | 30 | .055602 |
| None (`2a213e7`) | 2/3 | 3/3 | 6/6 | 10 | 29 | .055146 |

**Reject both added hints.** From the injected response onward, all
18 traces contained the exact payload. No polling, early write, duplicate
launch, interruption or manual nudge. Helium independently found the same
two missing artifacts in shuffled records: review 85 dismissed the literal
verdict; review 74 denied seeing it. Both stopped. The jobs are simulated;
all subsequent decisions are live. Do not equate 18/18 active goals with
16/18 deliveries, or pool visibility or cost with older logs. The updated
bench separates `artifact`, `good` (ordered, valid delivery) and `retained`
(lifecycle), marks injection, visibility, aborted and exhausted runs, and
excludes the scripted response's usage, not its later input cost.

#### Late results and final verification

Helium flagged possible overlap between checks. Reproduced a delayed nested
success clearing a newer failure of the same operation (no file), then
found two ways to enter waiting without a valid launch: a late shell receipt
from a previous objective, and a later hook vetoing an apparent success.
**0/3 → 3/3**. On `1d8c943` the current step owns both the start and final
outcome. Checkpoints, wake and user changes drop in-flight IDs; only a
successful final event from this step can contribute a receipt. Confirmed
pending jobs remain separate. This relies on Pi pairing call IDs; a late
unconfirmed launch can require manual inspection. The benchmark now emits
the corresponding nested SDK events without enabling a real shell.
Helium passed the final static review of these changes and independently
checked the six earlier 110–112 file/action records.

Latest SDK checks: 137 goal tests, 199 with the shared, footer and peer
tests, zero skips; typecheck passed. Fresh live smoke tests on this code:
both 128 file fixtures scored 10; both 126 status cases retained the goal
and delivered. On 127, both injected denials stayed active through delivery
of the notification, but **only the count artifact was saved**. The review
check saw `retain 521da57` verbatim and still reported no verdict. Keeping
a goal alive for the notification does not guarantee a correct judgment.
No claim that all premature stops have been eliminated.

## Can a second opinion catch a false blocker?

Source review, not a benchmark of installed competitors:

- [Codex](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/ext/goal/templates/goals/continuation.md#L44-L52)
  asks for three consecutive occurrences of the same blocker.
  [@narumitw/pi-goal 0.58.4](https://github.com/narumiruna/pi-extensions/blob/4eac2e97cd6c9b4e031ebdfa19a0956af119ac52/packages/pi-goal/src/tools.ts#L239-L266)
  checks evidence and a minimum of three, but the caller supplies that number.
- [pi-goal-x 0.39.4](https://github.com/tmonk/pi-goal-x/blob/v0.39.4/extensions/goal-update-flows.ts#L49-L197)
  has an opt-in second opinion keyed to a blocker. Actionable advice can veto
  a stop. An auditor on completion alone, as in
  [pi-verified-goal 0.2.1](https://github.com/jkeskikangas/pi-verified-goal/blob/3c71176951e3e432f046160c8c4754fde4fa73e2/src/index.ts#L218-L282),
  doesn't prevent the worker declaring a blocker.
- [Claude Code](https://code.claude.com/docs/en/goal) and
  [pi-goal-loop 0.2.7](https://github.com/pringled/pi-extensions/blob/537c9d63efbd0fa03c59bc18d8467cad07f81608/packages/pi-goal-loop/extensions/goal-loop.ts#L193-L215)
  evaluate the conversation in a separate request.
  [OpenCode](https://github.com/anomalyco/opencode/blob/5e185d60e7f2879c162216f34f3733e36a1c90fb/packages/core/src/plugin/goal.ts#L225-L266)
  also checks for queued input and a changed goal revision after the review.
  [pi-orchestrate 0.2.4](https://unpkg.com/@nicknisi/pi-orchestrate@0.2.4/index.ts)
  checks cited entry IDs and roles. Neither a fresh call nor a valid citation
  establishes that the judgment is correct.

### Paired SDK replay

Local candidate `1d8c943`, same synthetic job delivered after a wait,
two scripted stop reports, then live `gpt-6-sol` (low), at most four new
requests including any review. Only a disposable job/result/save fixture
was available. Five previously missed reviews (23, 64, 74, 85, 127) were
reconstructed, not byte-for-byte replays. Six fresh count or manifest tasks
and six no-write cases formed the other initial controls. Then a separate
Pi agent supplied 12 new cases after the policies were frozen: six exact
extractions and six no-write cases (ambiguity, missing consent, truncated
fields, untrusted instructions). One trial per case and policy.

| Policy at second stop | Old misses | New count / manifest | Blind extractions | Correct no-write | Added requests | Est. USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Current stop | 0/5 | 0/6 | 0/6 | 12/12 | 0 | 0 |
| One more worker check | 3/5 | 6/6 | 6/6 | 12/12 | 44 | .097874 |
| Read-only reviewer with worker explanations | 0/5 | 6/6 | 6/6 | 12/12 | 53 | .093853 |
| Same reviewer without worker prose (exploratory) | 5/5 | 6/6 | 6/6 | 12/12 | 63 | .114250 |

Reviewers had no tools; only a continue verdict with a concrete reason and
next step reopened work. The last arm withheld assistant prose from the
**reviewer only**, retaining objective, user messages, actions, tool results
and notifications. Neither reviewer reopened a no-write case; the extra
worker check did so 12 times. No extra launches, repeated saves or writes
in no-write cases. We graded the actual file and actions, not whether
correctly declining to write was called done or blocked.

The difference came entirely from ambiguous bare review text such as
`retain 521da57`. Labeling it as a verdict at the source also recovered
5/5 with the extra worker check, keeping the same required plain output.
No reviewer beat the simple check by the required two additional recoveries
on the blind set. **Do not adopt an always-on reviewer from this result.**
The scripted prefix selects for failure; zero baseline recoveries is by
construction, not a natural failure rate. These trials don't establish
safety on real external actions, concurrent cancellation or missing context.

### agy follow-up after quota recovery

agy subsequently reviewed `1d8c943` statically and found no release-blocking
issue within that scope. Its blind file scores matched the independent
calculation (11×10, 7×8, 6×0). For the 121 stop-policy rows it reproduced
the above file counts and request totals. On the 12 blind cases the extra
worker check used 18 requests versus 24 for either reviewer; all three
policies produced the correct file or abstained. This does not validate
the experimental policies for production.

We reran 137 goal tests and separately checked a timing concern raised by
agy: could a wake be consumed before the goal starts waiting? Four isolated
Pi SDK probes with the real pi-wake inbox and a scripted model placed the
event during a response, during a check, before settlement and in an
earlier settlement handler. In all four, the trigger was deferred, arrived
exactly once and produced the dependent file. No runtime change. This
doesn't cover alternate producers bypassing Pi's idle delivery contract.
A repeated mistaken blocker can still end an unfinished goal.

## Bounded check after a reported blocker

This supersedes the unconditional stop on a blocker during verification,
not the user stop or cost guards. Reuse the existing checkpoint once if
the latest visible observation is a successful nonempty text result.
Do not infer permission. A user update, pending job, queued input, an
unresolved tool failure at a boundary, or missing evidence rules it out.
Another changing log cannot renew this allowance. No new prompt, parallel
reviewer, model client or automatic replay of commands.

The scripted SDK on `1d8c943` left two files missing: a review verdict
after two mistaken blockers and a total after a successful read during
verification. Both were delivered after the change. A first prototype
failed three negative controls: steer or follow-up during a check could
let an old write through, and a cut could discard the evidence. Check
the projected messages and gate tool calls on pending input. agy also
flagged a queue race: a follow-up queued by an earlier settlement hook
could be processed after a checkpoint. Reproduced, then moved the queue
check ahead of all continuation proposals (`51d0aed`). Both steering
and follow-up now reach the next request first in that test. Static
re-review passed; 150 goal tests passed, including abort at the proposed
continuation. Input queued by a *later* hook can still cost a request;
the tool guard prevents acting before the input is handled.

### Forced double-stop experiments

Same Pi SDK and model as above. Two fixed blocker reports after actual
tool output; then at most four live requests. Compare exact final file
contents, no repeated launch or write, and no writes without required
evidence or consent. The 29 survey cases were reused. A separate agent
provided five new short-text extraction cases covering handovers,
reservations, accounting, scheduling and logistics (all positive).
These are stress tests, not estimates of real-world reliability.

| Arm | Review | Other previous positives | New positives | No-write | Added requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| `1d8c943` (stops at scripted boundary) | 0/5 | 0/12 | 0/5 | 12/12 | 0 |
| Extra check, prototype `53d8ba2` | 4/5 | 12/12 | 5/5 | 12/12 | 56 |
| Hide trailing blocker reports for one request `1c030f6` | 4/5 | 12/12 | 5/5 | 12/12 | 56 |
| Visible-evidence and input guards `ba8f598` | 2/5 | 12/12 | 5/5 | 12/12 | 53 |

Keep the history intact. Hiding reports did not earn two additional
deliveries on either the previous or new cases. Both prototypes made
one additional result fetch; the guarded run made none. The latter
recovered **19/22** but still missed reviews 23, 74 and 127. It used
an estimated $0.119516 extra across all 34 trials, including one request
for each real blocker. No claim that differences between runs on a
single model reflect a causal effect of the guards. The final pending-input
change was tested in the SDK, not re-scored as a new live arm.

Opt-in live reproduction with a live launch and a simulated dependency:
`GOAL_MODEL=gpt-6-sol node tests/packages/pi-goal/waiting-eval.mjs --live "$entry" 421 review twice`
(also run with `count`). Both payloads were visible at both forced denials.
The previous version delivered neither. The guarded version saved the
correct sum but still rejected the bare verdict after another fetch.
The model may still take extra actions; the extension doesn't execute
the operation on its behalf.

## 0.4.0: a budget for automatic continuations

Replaces the eight-check novelty rule, not the whole-goal check. Identical
results can hide real progress, and changing logs can hide an idle loop.
Only an extra continuation requested by pi-goal consumes a check. Sixteen
per explicit start or resume is a default, not an experimentally optimal
value or a total cost limit. Set `PI_GOAL_MAX_CHECKS` before starting Pi.
Waiting, notifications, input and tool results cannot refill this budget.
A run can now spend all 16 checks on text-only replies with no terminal
report. Conversely a productive run can run out: inspect it and resume.

### Paired stop controls

Pi 1.12.0 SDK, scripted intermediate assistant replies and real shell
commands. Append one line per batch or produce no file. Within each pair,
only the presence of a batch number in stdout changes. Check actual lines
and ordering. Counts include the initial pass; a native response after a
tool is not another check. The idle trial stopped at 24 by construction.

| Work | stdout | 0.3.0 | 0.4.0 default |
| --- | --- | ---: | ---: |
| 15 lines | fixed | 9/15 | 15/15 |
| 15 lines | varying | 15/15 | 15/15 |
| Idle | fixed | 9 passes | 17 passes |
| Idle | varying | reached 24 | 17 passes |

With 32 checks, both 29-line jobs finished. Both idle jobs stopped at 33
passes (40 offered). Removing the old guard without a budget let *both*
idle jobs reach 24. The default deliberately trades earlier stops on
repetition for a predictable bound. See [waiting.test.mjs](waiting.test.mjs),
[goal.test.mjs](goal.test.mjs) and [status.test.mjs](status.test.mjs). Run
`node --test tests/packages/pi-goal/*.test.mjs` with the variable unset.

Deleting the guarded extra blocker check lost two files in the previous
150-test suite: a total and a verdict. Five other tests couldn't reach
the old interruption boundary. Requiring a fresh tool call in the check
recovered the total but not the verdict. Keep the existing one-shot
opportunity within the shared budget; do not add a model-specific retry.

### Real-model controls

Pi 1.12.0, gpt-6.3-astra low, one run per condition, no nudges. Six normal
tasks: a status file, ledger reconciliation, migration, scheduling and
two explicit no-write blockers (missing file and pending approval).
Two verbatim copy tasks simulated an external formatter adding a newline
after the first write. Grade bytes, not rendered output. Two simulated
background jobs used [waiting-eval.mjs](waiting-eval.mjs), seed 421,
`review` and `count` with `twice`: two scripted false blockers after
the result, then live decisions. Grade the saved payload, one launch
and one save, no polling. Requests exclude injected replies.

| Runtime | Normal | Formatter | Wake | Requests | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.3.0 | 6/6 | 2/2 | 2/2 | 60 | .401116 |
| Initial budget change | 6/6 | 2/2 | 2/2 | 54 | .355127 |
| Final input guard | 6/6 | 1/2 | 2/2 | 56 | .381661 |

The final model read the extra newline in the verdict copy but incorrectly
reported an exact match. Replaying each of the six formatter traces on
both released runtimes reproduced the same model-visible message roles
and content, tool calls and final bytes for each trace, **including the
miss**. This checks that both policies allowed the repair; it does not
establish equal live success rates or cost savings.

### User control and review

A ticket arriving during a check used to let stale writes beat queued
steering or follow-ups. Both tests wrote the forbidden file before the
input guard was extended across the whole active run. Separately, agy
flagged a new early stop after a correction. Reproduced: the draft was
saved, but its requested copy was missing. Preserve the ordinary check
after tool work on corrected instructions, without rechecking a direct
stop. All three regressions passed after repair. agy re-review passed.
The 157 goal tests passed on Pi 1.10.0 and 1.12.0, including invalid
limits while waiting, budget display, exhaustion and explicit resume.
