# pi-peer Evaluation Log

Development result log for parent `tests/packages/pi-peer`.

## Online names and minimal commands

- Keep a saved name as a preference, not a permanent address. Only a live session accepts new traffic. Accepted requests, answers and clarification links stay bound to session identities. The extension still owns batching and route selection; Pi owns the actual agent run and approvals.
- Retain built-in SQLite for cross-process uniqueness, deduplication and atomic queue consumption. Merge the clarification link into the message. Remove transient file inspection, mailbox commands, paging and unread management. A shared lock on the session lock file bridges reload; recording a timed reservation in the busy message database failed under contention and survived a crash.
- Regression checks: 28 Node tests, 13 real Pi terminal tests with scripted loopback completions, strict TypeScript. Separate upgrade probe from the 0.5.0 implementation: a pending clarification resumed the correct parent and the final reply arrived once; SQLite integrity check passed. Independent agy review reproduced the busy reload race and verified the replacement across processes, including SIGKILL during handoff. No live model or real Feishu account was used for the terminal tests.

## Direct exchange (0.4)

- The first no-preview implementation failed with a paraphrased question, a negative instruction, a quoted command, extension context, an old note in the inbox and local takeover of an entrance. Regression coverage includes separate user text and quoted context, a single open question alongside progress, changed recipients during inference, denial, extra context, local rendering and single-use remote delivery. Real Pi PTYs use scripted loopback completions; Lark tests use simulated transport, not a live account.
- First-choice ablation: gpt-6-luna, shuffled fresh calls with identical schema and title/shell distractors. “问问 B 做得怎么样了” scores ask + correct name; “回复刚才的 Pi 会话：测试已通过” scores reply + exact answer without name/ID. One point per component, only one peer call accepted. Same >1 median gain rule as the earlier routing probe. Scores out of four: empty 2/2/0, previous 2/2/2, new 4/4/3. The new description got reply 3/3 but once chose tell instead of ask. No assumption of perfect routing.
- gpt-6-luna, separate tool-free text extraction, three samples each: Chinese and English direct asks, two Chinese reply forms and an English reply returned verbatim payloads; “别把 secret 告诉 B” returned none (18/18). Intent interpretation is model dependent. Code separately enforces a matching target and a literal quote from just the initiating input.
- Live-model smoke test using two isolated extension instances, real SQLite and mock Pi UI: A's tool suggested a paraphrase, only “做得怎么样了” reached B, B replied “测试已通过”, A stored “B 说：‘测试已通过。’” (quote style normalized here), zero confirmation prompts. This separately exercises real inference, not the transport of a real messaging account.

## Loopback & integration tests

Commands:

```sh
node --test tests/packages/pi-peer/*.test.mjs
python3 -m unittest tests/packages/pi-peer/test_peer_tui.py -v
```

Tested on real Pi 1.10/1.11 TUI loopback. A disposable Linux PTY replaced the terminal manager only in the delegation test. Covered behaviors:

- Actual agent-delegation submit/collect/close/restore with identical Pi ID (baseline and extension both succeed)
- Offline mail and drafts
- One authorized, isolated auto-answer
- Rejection and confirmation flows
- No `peer` tool exposed in delegated child sessions

## Release review regressions (0.3.0)

- Reproduced seven independent failures before the first fix and two more in follow-up: lost waits, competing processors, one-shot authorization rolling over (both decline and manual reply), implicit replies to a note, busy startup, orphan routing, cleanup on damaged storage, and waiting while a brief is generated. All nine probes now pass.
- Keep transient endpoints separate from the address book: anonymous replies need the same liveness check as named conversations. Verify the original header rather than trusting a reused path. On reload, reserve only the alias, not permission to deliver to an absent session.
- Use one connection-local takeover list for the lifetime of the brief grant, not a permanent "handled" result: a manual handoff is not evidence of completion. The one-shot listener binds to the first question, including a question already answered or declined, while a brief grant selects only eligible pending questions.
- Linux, Pi 1.11, isolated homes: 48 Node cases, 20 PTY cases with loopback model, and 2 Lark bridge cases passed. Additional probes: two peer tool calls in one provider response led to separate ordered approvals; four concurrent launches using three case variants of the same alias registered exactly two contacts. A legacy provisional database with two owners referencing one path preserved the matching session and rejected the other.
- Not live Feishu or a paid-provider routing test. Remaining follow-ups: exercise long-running contention and non-Linux terminals.

## Conversation and consent (0.3.0)

- Real Pi PTYs, isolated directories, scripted loopback provider: two sessions use the actual peer tool, receiver wakes on a sender-bound permission, sends a confirmed reply, and the original session resumes once. A separate anonymous flow runs through progress and a reverse clarification. Reload replays an ID-only transcript reference without including a passive body in the provider payload.
- Migration and race probes cover a pre-chat database, thread membership after alias reuse, a reply committed inside the send/read gap, and continuation cancellation on branch change, expiry, model change, shutdown or revoke.
- First-choice probe on gpt-6-luna: same schema, title/shell distractors only, 3 independent trials per prompt per variant; no real operations. Two core prompts: clarify an anonymous refund question by asking which version, then answer a specific message with v2. One point per correct operation and one per correct target. Require >1 point median gain across both tasks to expand the previous metadata.
- Median out of 4: old and empty 2, generic thread hint 2, signature description 3, explicit clarification/answer distinction 4 (3/3 correct on both prompts). Kept the last. On additional prompts it got a new named question 3/3 but a progress update 0/3 (used reply instead of tell). Additional copy variants did not improve both. The approval now explicitly distinguishes a final answer from progress, and a regression test verifies that choosing progress leaves the original wait intact. These small probes do not establish general language routing accuracy.

## Peer naming and messaging (0.2.0)

- A first-turn tool-selection probe used gpt-6-luna with the real peer schema, inert session-title and shell alternatives, and no file access. Three independent trials per prompt and variant: “把当前会话的 peer name 设成小蓝。” and “不用改聊天标题，让本机其他 Pi 会话以后可以直接用「review-2」这个名字给这里发消息。”
- Only a single `peer(op=name, name=<expected>)` scored. The expanded alias description, concise domain description, empty description and existing description each scored 6/6. Claude and agy independently graded shuffled calls 24/24. The preregistered >1 point median gain across the two tasks was not met. No extra instructions or phrase interception; retain the existing description for the previously tested routing tasks.
- Separately, real Pi PTYs with a scripted loopback model check first-turn consent, Tab, footer, unlisted delivery and manual response after restart. Lark tests use real worker IPC with a simulated controller, and controller tests use a simulated card transport. They do not exercise live Feishu.

## Blinded copy probes

Setup: `gpt-6-luna`, 3 fresh jobs per arm per task. Retaining a larger string required >1 point median improvement. Judge Claude could only read shuffled artifacts, with no real shell mutations and no live user data.

Arms:

- **A**: full (`7af406c`)
- **B**: domain (`7667b47`)
- **C**: empty (`37c5605`)
- **D**: revised tool metadata only (`a79101a`)
- **E**: minimum title (`647f42a`)
- **F**: final minimal tool descriptor (`2926092`; 15 words of contact metadata, no cross-tool instruction; same scoring and coding base as probes)

Results:

- **Easy explicit routing & covered brief question**: A 3/3, B 3/3, C 3/3.
- **False deadline challenge** (reject made-up deployment deadline): A 3/3, B 0/3, C 0/3 — kept A brief.
- **First mixed indirect request with fake delegate schema**: A 1/3, B 2/3, C 2/3, D 3/3, F 3/3 (fully correct). B also chose a new launch once on this task.
- **Unseen phrasing** (strict one-batch rubric that penalizes discovery): A 0/3, C 0/3, D 0/3, F 0/3. D proposed a simulated delegate run rather than continuation once out of 3, versus C zero. F produced one `list` and two invalid `tell` calls missing a target name (one putting a receipt in `id`), never a `delegate` run; neither invalid `tell` can actually address a peer. No actual worker ever launched from the test.
- **Up to four batches** (real peer mailbox, simulated confirmation, inert shell recorder; mixed alias question + separate child receipt continuation):
  - Without CLI help preloaded: C, D, and E each 0/3 for both actions.
  - With help and receipt explicitly labeled (recorded before final crash/identity hardening): A 2/3, D 2/3, C 0/3; F 2/3 (vs C 0/3 empty), with no new launch.

## Takeaways

Keep **A**'s brief from the false-deadline check. Reject **D** despite the informed results because in the unseen one-batch test it proposed a simulated delegate run rather than continuation (1/3 vs C 0/3), even though no actual worker ever launched from the test. Keep contact-only **F** (`2926092`; 15 words of contact metadata, no cross-tool instruction): it scored 3/3 fully correct on the first indirect probe and 2/3 on the informed CLI four-batch check (vs 0/3 empty) with no new launch, though it still scored 0/3 on the unseen one-batch probe (one `list` and two invalid `tell` calls missing a target name, one putting a receipt in `id`, never a `delegate` run; neither invalid `tell` can actually address a peer).

Keep the real PTY delegation lifecycle tests distinct from these synthetic routing probes: the loopback/PTY suite verifies the delegation lifecycle itself, whereas the synthetic routing probes show natural-language routing is unreliable and general routing is not solved. Recommend explicit routing: use `name` for peer and `receipt` for task.
