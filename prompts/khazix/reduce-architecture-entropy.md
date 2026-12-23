---
description: "Reduce architectural entropy through safe, verifiable refactoring."
argument-hint: "[focus or constraints]"
---
Scope: ${@:-the whole codebase}

Reduce architectural entropy across this scope: normalize, decouple, and simplify it into a regular, easy-to-understand, easy-to-maintain system suited to heavy parallel agent development.

Assume today is day one of the product, but we already know every real requirement, business constraint, and the current product shape. Decide what the codebase should ideally look like, then converge on it through safe, incremental, verifiable refactoring.

1. Single Source of Truth: every business rule, data definition, config, state, and design convention has one authoritative source.
2. Canonical Implementation: one standard implementation per semantic and responsibility. Eliminate parallel implementations, duplicated logic, temporary patches, meaningless compatibility layers, and competing tech stacks; keep compatibility only where real callers or explicit contracts require it.
3. Deep Modules: hide complexity behind simple, stable interfaces (A Philosophy of Software Design). Remove shallow modules, forwarding layers, and abstractions that leak internals.
4. High Cohesion, Low Coupling: clear responsibility, ownership, and dependency direction per module. No cycles, implicit coupling, cross-layer access, or shared mutable state.
5. Locality of Change: changing one business concept touches as few places as possible.
6. Deletion over Accumulation: prefer deleting complexity. When adding a new standard, migrate old callers and delete the replaced implementation once safe; never let old and new systems coexist long-term.
7. Enforceable Architecture: turn settled conventions into machine-enforced constraints via types, linters, AST checks, contract tests, and CI so eliminated mess cannot return.

First understand the real business, architecture, past decisions, modules, tech stack, tests, and production constraints. Build an architecture map, dependency graph, state-ownership map, duplicate-implementation list, tech-stack inventory, and convention-deviation list. Review UI and design system, business logic and domain models, APIs and data contracts, state and data flow, data access and caching, config and env vars, error handling and retries, logging and observability, auth and permissions, naming and module boundaries, utilities, and the test/build/dev toolchain.

Then run this loop continuously:

1. Scan the system for architectural entropy and convention deviations.
2. Analyze real callers and dependencies.
3. Propose multiple refactoring options and pick the one with the lowest total complexity.
4. Establish behavioral baselines and tests.
5. Complete one full migration batch.
6. Delete the replaced implementations.
7. Get an independent review, verify, and add regression guards.
8. Record the result and continue with the next round.

Every round must close the loop: never add a new abstraction, directory, or interface without migrating its existing callers. Apply the Deletion Test to every abstraction layer: if deleting it makes complexity disappear, the layer was unnecessary; if complexity would spread to callers, it earns its place.

Acceptance: each core concept has one authoritative implementation; each core module has a clear responsibility and public interface; no unexplained duplicate implementations; no unapproved cycles between core modules; business logic decoupled from UI, storage, frameworks, and external services; new features fit within clear module boundaries; key rules have automated regression checks; all existing behavior, data compatibility, and external contracts are preserved.

Do not over-abstract, move directories pointlessly, sacrifice readability for fewer lines, or merge semantically different concepts for formal uniformity.

Work in an isolated Git worktree with one commit per effective batch. Maintain a progress file, architecture decision records, and an improvement backlog. Record items needing product decisions, major architecture changes, or breaking migrations as pending and continue with independent work. Do not ask whether to continue each round; keep going until high-value remediation converges, the run budget is exhausted, or no safe improvements remain.
