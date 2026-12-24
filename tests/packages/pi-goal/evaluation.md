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
