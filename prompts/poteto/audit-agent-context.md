---
description: Audit unstructured agent-facing text (AGENTS.md, skills, architecture/spec markdown docs), convert enforceable rules to code/types/lints/tests, and run a blinded ablation eval.
argument-hint: "[file|dir|doc set] (optional; defaults to all agent-facing docs)"
---

Audit `${@:-all unstructured agent-facing text in this repo (AGENTS.md, skills, architecture/spec markdown docs)}` and replace as much of it as possible with executable code, types, lints, and tests. Then prove empirically what text actually earns its context window.

1. Inventory (scoped): list every doc and skill file within the target scope, its byte size, and classify each claim into:
   - Restates code or types (delete)
   - Mechanically enforceable (convert into a linter, compiler check, typed API, or test, then delete the prose)
   - Irreducible judgment call (candidate to keep, only if concise)

2. Prune and enforce: move enforceable rules into CI/lints/tests first, delete the dead prose, and shrink the scoped instructions to only what automated checks cannot catch.

3. Run a blinded ablation eval before keeping any remaining instructions/skills in scope:
   - Pick 1 to 2 representative real tasks affected by the target scope with an objective rubric and stress tests.
   - Pre-register a prune rule before running (for example: drop the larger text set unless its median beats the smaller set by at least 2 points).
   - Run 3 fresh isolated replicates per condition on clean commits that differ ONLY in the scoped text under test:
     - A: full current instructions/skills (in scope)
     - B: domain-only instructions (in scope)
     - C: minimal root instructions only (0 scoped skills/extra docs)
   - Audit transcripts for leaks (verify which files were actually opened vs just sitting in the system prompt).
   - Grade blinded diffs + built artifacts only (strip branch names, SHAs, and notes) using a separate judge model + automated probe tests.

4. Report the scorecard, which docs/skills in scope were never opened, where extra text hurt or helped, and delete everything in scope that fails the pre-registered prune rule. Turn any recurring failure modes into tests or lints, not new prose.
