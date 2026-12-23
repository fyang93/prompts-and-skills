---
description: Create or update a concise, Bitter-Lesson-aligned goal in GOAL.md, isolating sub-goals under .goals/ to keep agent context lean.
argument-hint: "<goal, update, or constraint>"
---
Input: ${@:-<none provided>}

If no input is provided, ask me what goal to record or update and wait.

Follow `bitter-lesson`: this is a goal-only request. Edit only goal document(s) and stop without changing code or starting implementation.

## Clarify if fuzzy (optional)

If the input is vague, shallow, or could name a different problem, pause before writing and briefly offer:
- 2–3 sharper domain terms or the actual problem shape (if they want a full dive, point them to `/reframe`).
- A deeper, evidence-based version of success (if they want to push further, point them to `/sharpen`).

Skip this when the input is already clear.

## Structure & context isolation

Keep agent context lean (same principle as `audit-agent-context`):

- **Single-goal project**: record directly in project-root `GOAL.md`.
- **Multi-goal project**: keep root `GOAL.md` as a short index (shared project constraints + concise links to each sub-goal file), and put each distinct sub-goal in its own file under `.goals/<group>/<name>.md` (e.g., `.goals/cli/`, `.goals/packages/`, `.goals/skills/`). That way agents only load the sub-goal relevant to the current task.
- When updating an existing project, follow its existing layout. If the target goal is ambiguous, ask before editing.
- Preserve all unrelated goals and shared constraints.

## Updating an existing goal

- Revise the relevant section in place instead of appending history or changelog notes.
- If the new input replaces an old rule, remove the obsolete wording cleanly.
- If it conflicts with an existing goal or constraint, stop and ask which one should change rather than silently overriding it.

## What belongs in a goal

Keep only three things:
1. **Outcome** — what becomes true or what the user can do (1–2 sentences).
2. **Firm constraints** — real boundaries that must not be violated (security, data safety, scope, compatibility). State each once, plainly.
3. **Observable success** — behavior, not implementation: direct proof from the outside that it worked (a real user flow, key failure mode it must reject, or an existing verification command — not just "typechecks pass").

Leave out (or challenge briefly if included in the input):
- Proposed solutions, libraries, CLI flags, UI trivia, or step-by-step plans — unless I explicitly require them as firm constraints. Treat suggestions as hypotheses.
- Rules already enforced by code, types, lints, or tests (or better moved there instead of prose).
- Defensive negation lists ("do not fake success", "do not silently fail", "do not treat X as Y").
- Progress notes, status updates, or benchmark specs heavier than the task itself.

## Finish

Keep each goal concise and scannable (roughly one screen or less), written in the language of the existing goal file(s). Report what you created or updated, any split into `.goals/`, and anything you left out as an implementation detail or candidate to enforce in code/tests instead.
