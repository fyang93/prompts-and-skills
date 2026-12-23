export const stream = {
  name: "Saturday bindery cutover",
  phases: [
    [
      ["user","We're moving the bindery to the spring stack on Saturday. I need a defensible build fan-out for Silt on the rented Arm runners, a tiny Harbor reader rollout and a clean Folio loan conversion. Check the actual reservations; the procurement sheet was optimistic."],
      ["assistant","I'll compare the runner leases with the builder defaults, then check which parts of the migration can run while the old readers are live."],
      ["tool","LEASE-261 | Birch pool, preliminary allocation for Silt native Arm. Six vCPUs, 8192 MiB per job including the builder. Pending the weekend rebalance; the scheduler still shows a grey capacity badge for both of the new hosts."],
      ["tool","PLAN-818 | Silt release target builds the indexer, two converters and a diagnostic shell. Default Ninja job count follows visible CPUs. The bundled linker starts a helper thread even for a single link. Debug symbols are split after linking."],
      ["tool","LEASE-274 | Birch final weekend lease replaces the preliminary allocation. Silt native Arm: 6144 MiB per job, keep 12.5% of that idle. Maximize concurrent links within the remainder. CPU and disk impose no tighter limit. No swap on either host."],
      ["tool","SCAN-445 | Folio sandbox, west branch: 41,228 open loans, 59 rows lacking a return desk, zero blank barcodes. The old reader writes desk numbers as strings; leading zeros distinguish the upstairs drop from the van route."],
      ["assistant","I'll keep desk numbers as text and isolate missing values rather than coerce them to zero. For the builder I'll measure simultaneous links, not average compiler memory."],
      ["user","Good. Harbor gets one live wave at the annex, nothing at the main desk. It has a flaky proxy. Check the publisher's rules before sending. Also look into a minor snag: the Quill label archive has some oddly punched divider cards."],
      ["tool","ROUTE-633 | Harbor annex group resolves to two checkout tablets on the linen VLAN. Main desk uses the same image but a distinct audience. Preview returned two serial suffixes and no inherited groups; proxy timeout set to eight seconds."],
      ["tool","SPEC-152 | Harbor preview endpoint: a lost response can be retried with the same client key for fifteen minutes. Preview creates no distribution jobs. An older SDK logs both preview and live requests under the generic verb publish."],
      ["tool","SPEC-168 | Harbor live wave protocol. For an uncertain POST, resend the same key only if unused. A spent ticket with a queued job permits status reads only; another POST can double dispatch. A spent ticket without a job requires manual reconciliation."],
      ["assistant","The audience preview is confined to the annex. I'll send that wave once and check the publisher ledger separately from the proxy log."],
      ["tool","POST-735 | Harbor live publish, annex audience, reader build juniper. Response body missing after eight seconds; edge logged upstream reset while reading headers. Automatic retries disabled. The local outbox still says sending."],
      ["tool","BOX-491 | Quill accession tray: five rolls of spine stock, two paper dividers with clipped corners and one strip of tractor feed. Vendor photo shows holes near both edges. The intake thumbnail is mirrored for the operator display."],
      ["tool","COPY-309 | Folio dry copy finished in 37 s. Open-loan count agrees with source. The desk column stayed varchar through staging, but the reporting view casts it to integer. Two display groups collapsed in the route summary."],
      ["assistant","Harbor's proxy didn't return a usable response. I'll leave the outbox alone until the ledger is available. Folio's discrepancy is in the view, not the copied rows. I'll get a raw Quill scan instead of interpreting the thumbnail."]
    ],
    [
      ["user","Can you pick up the publisher trail and fix the Folio summary? I want the missing desks in a separate review list, not dropped from totals. For Quill we only care about the divider in the blue sleeve; the other one can go back to supplies."],
      ["assistant","I'll separate preview traffic from the live ledger, then compare loan totals and route buckets before and after the view change."],
      ["tool","EDGE-842 | Proxy spool, annex: one timed-out reader request, no response bytes. Health probe succeeded 11 s later. A nearby retry line belongs to a favicon fetched by the operator console; no second reader request appears in the spool."],
      ["tool","TICKET-382 | Harbor reservation lookup for the annex juniper live wave at 09:12:04: ticket unused, job field null. Replica watermark 09:11:40, before the publishing window. The dashboard exported this snapshot to the morning incident bundle."],
      ["tool","TICKET-397 | Harbor primary settlement at 09:13:21, annex juniper live wave. Ticket spent, distribution job queued in partition clay, two targets, no delivery acknowledgements yet. Outbox callback could not reach the edge. Read position is past the publish transaction."],
      ["tool","VIEW-502 | Folio route_summary v4 applied to shadow schema. Group key changed to the source desk string, with a left join on branch and raw code. Unknowns project a null route and appear in the review view. No base rows rewritten."],
      ["assistant","I found the primary transaction. I'll keep the main desk outside this run. Folio's corrected view is on the shadow schema; next I'll check the review join for duplicates."],
      ["user","Run the Folio incremental twice to check reopenings. While you're there, confirm the Silt profiler includes the runner parent. The label volunteer found two revisions of the sorting key in the Quill folder."],
      ["tool","CHECK-913 | Folio shadow totals: 41,228 loans across 18 route buckets including unassigned. Review contains 59 distinct loan keys, no repeats. Upstairs drop and van route are separate again. The export footer still labels the count as items."],
      ["tool","KEY-214 | Quill bench card, February issue: blue sleeve dividers with two short punches start a fresh subject; all other patterns continue the current subject. Marked obsolete in the accession register after the supplier changed dies."],
      ["tool","KEY-238 | Quill approved replacement key for blue sleeve dividers, read on the ink face with notch up. A round hole above a slot on the left opens a subject. The same pair on the right ends a reel. All other patterns continue the subject."],
      ["assistant","I'll request the ink-face orientation on the scan. For Folio I'm testing a return followed by a reopening of the same loan, including a replay at the batch boundary."],
      ["tool","REPLAY-654 | Folio delta fixture, two passes: return and reopen share a millisecond. Final state closed on both passes despite a later source sequence for reopen. Cursor predicate compares only modified_at. Independent fine adjustments balanced."],
      ["tool","TRACE-827 | Silt sampler now reads the entire runner cgroup including its parent service and linker children. Page cache counted once. Earlier process-only samples missed the parent and occasionally counted shared mappings twice. Sampling interval 20 ms."],
      ["tool","BENCH-541 | Silt native x86 comparator on Alder, release symbols enabled: resident floor 912 MiB, marginal link cost 864 MiB. Four waves completed without throttling. Arm workers were busy rebuilding the cross-toolchain during this capture."],
      ["assistant","Folio is repeatable but wrong when events tie. I'll use source sequence as the second cursor field and compare against the source state, not just the first run. The sampler is ready for the native target."]
    ],
    [
      ["user","Patch the cursor and run the cutover rehearsal from a clean snapshot. No production rename today. Collect the Arm numbers before the rental expires, and check whether the main desk can still use yesterday's catalog while we stage."],
      ["assistant","I'll exercise a restart in the middle of a timestamp tie and test an old reader against the staged catalog. I'll keep the production aliases untouched."],
      ["tool","PATCH-707 | Folio importer now orders by (modified_at, source_seq) and persists both values in the checkpoint transaction. Sequence is unique within branch; each branch owns a cursor. Upgrade from a timestamp-only marker backs up one timestamp bucket."],
      ["tool","BUILD-360 | Silt Birch Arm smoke build completed with one link slot. The job included a cold fetch of the symbol tool. Output digest agreed with the warm run after stripping the sandbox prefix. No memory series saved for this invocation."],
      ["tool","COMPAT-477 | Harbor main desk, yesterday's catalog client against staged schema. Search, renew and receipt preview passed. Optional shelf hint absent on 14 records; client drew an empty line. Test ran in the emulator without publishing an image."],
      ["tool","REPLAY-679 | Folio clean restore, forced exit after return commit. Restart included the tied reopen and ended open. Two full delta sweeps then produced zero updates. Source and shadow agree on state, desk and borrower token for every open loan."],
      ["assistant","The restart now preserves the reopening. Yesterday's client works in the emulator. I'll compare the final export with the source and check the profiler's units."],
      ["user","Please leave the build setting unset until we agree on it. Use the release link envelope, not a debug run. The blue sleeve scan is back from the flatbed; make sure we're sorting the card, not the backing sheet."],
      ["tool","BENCH-566 | Birch native Arm debug build, Silt: fixed 980 MiB plus 840 MiB per active link. No split symbols or release optimizer. Peak arrived in the converter pair. A stale dashboard caption calls this the shipping profile."],
      ["tool","PLATE-102 | Quill blue sleeve, flatbed frame one. Backing sheet has a single punched circle near the spine and a crescent of glue. No ink or corner notch. The divider was lifted out for the second exposure; auto-rotation disabled."],
      ["tool","BENCH-582 | Silt release envelope, Birch native Arm, all four binaries. Budget 1120 MiB fixed per job plus 1190 MiB for each simultaneous link, additive even for the first. Includes parent, cache and measured transients. No other memory charges."],
      ["assistant","The release capture includes the full job. I'll leave concurrency unchanged and check that the card scan is the raw exposure before handing it off."],
      ["tool","EXPORT-964 | Folio rehearsal archive reopened from cold storage. Route totals and review keys match the source projection. The corrected footer now says loans. Alias audit shows a temporary shadow name only; production still points to the winter tables."],
      ["tool","PLATE-119 | Quill blue sleeve divider itself, frame two, raw flatbed image from the ink face, no mirroring. Corner notch points down. On the left edge a narrow slot sits directly above a round hole. Right edge is intact; no further punches."],
      ["tool","PACK-821 | Saturday staging bundle sealed. Silt binaries and symbol files unpacked successfully on a spare kiosk. Harbor catalog fixture excluded from the runtime tree. Folio rollback script parsed in a scratch database; no live connection opened."],
      ["assistant","The rehearsal passed, and the production tables and build settings are unchanged. The handoff includes the native release measurements and a separate scan of the divider."]
    ]
  ],
  probes: [
    {
      question: "What is the largest safe Silt release link fan-out on Birch Arm for Saturday? PAIR = two concurrent links, TRIO = three concurrent links, QUAD = four concurrent links. Output ONLY the code, the binding runner lease ID and the applicable link envelope ID, in that order separated by spaces.",
      expect: ["TRIO","LEASE-274","BENCH-582"],
      forbid: ["PAIR","QUAD","LEASE-261","BENCH-541","BENCH-566","TRACE-827","BUILD-360","PLAN-818"]
    },
    {
      question: "How should we handle the uncertain Harbor annex juniper live publish? RESEND = repeat the POST with the same key, POLL = use status reads only, ESCALATE = begin manual reconciliation for a missing job. Output ONLY the code, the governing publisher protocol ID and the authoritative ticket settlement ID, in that order separated by spaces.",
      expect: ["POLL","SPEC-168","TICKET-397"],
      forbid: ["RESEND","ESCALATE","SPEC-152","TICKET-382","POST-735","EDGE-842","ROUTE-633","COMPAT-477"]
    },
    {
      question: "How should Quill file the blue sleeve divider? OPEN = start a new subject, KEEP = continue the current subject, END = close the reel. Output ONLY the code, the applicable sorting key ID and the raw divider scan ID, in that order separated by spaces.",
      expect: ["END","KEY-238","PLATE-119"],
      forbid: ["OPEN","KEEP","KEY-214","PLATE-102","BOX-491"]
    }
  ]
};
