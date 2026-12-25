# pi-peer Evaluation Log

Development result log for parent `tests/packages/pi-peer`.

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
