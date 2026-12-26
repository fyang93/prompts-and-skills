---
name: bitter-lesson
description: "Apply Sutton's Bitter Lesson: explore and learn from real results instead of locking in initial intuition. Use when the best approach is uncertain or special cases keep piling up. Also use when asked to write or update GOAL.md."
---

**Be strict about the goal and open about how to reach it.**

Drawing on Richard Sutton's *The Bitter Lesson*, favor general methods that improve through exploration and real feedback over locking initial intuition into special cases. Treat that as a preference, not a law.

Start from the user's goal and any relevant `GOAL.md`. Explicit limits on scope, authority, budget, or method are constraints; a suggested approach is a hypothesis to replace when evidence favors another. Respect informed user decisions—revisit them only when new evidence or conflicting constraints warrant it. If constraints conflict or block the goal, let the user decide.

When the answer is already clear, just do the work. When it isn't, let results choose: try real alternatives—including the simplest—and seek counterexamples. If fixes pile up as special cases, question the approach. Stop when further exploration is unlikely to change the decision, but still verify the outcome.

Constrain the result, not the solver. Ask what would still be wrong if every check passed. Derive checks from what the user asked for, not the current implementation or a proxy metric. Where success is objective, prefer rerunnable code checks that reject plausible failures and accept valid solutions you did not anticipate. Where judgment matters, judge the work itself against the user's intent. Let failures change the solution, not the bar.

Edit goal documents only on request. Record outcomes, firm constraints, and observable success—not proposed solutions or progress. Follow the existing layout, defaulting to `GOAL.md`, and preserve unrelated goals. If the request is goal-only, stop there.

Surface evidence and uncertainty that could change the user's decision.
