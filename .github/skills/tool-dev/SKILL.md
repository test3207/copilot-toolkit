---
name: tool-dev
description: Create, update, or review tools (prompts, agents, skills, CLI scripts, MCP servers) following workspace standards. Owns the create / update / review flow, the file-size budgets, the extensibility gate, the context-engineering rules, and the Confirm Design Gate for bug-fix updates. Use when asked to add a new tool, modify an existing tool's prompt / agent / skill, or audit a tool's design.
argument-hint: "create|update|review <tool name> [request]"
---

# Tool development (meta)

Workspace standards for creating, updating, and reviewing tools. Host-agnostic body; this skill declares no `tools` of its own.

## When to use this skill

- The caller says "create tool <name>", "update tool <name>", "review tool <name>", or runs `/tool-dev create|update|review <name>`.
- The consumer has `.github/agents/` and `.github/skills/`.

When NOT to use it:

- The caller wants generic coding help — that's the default agent, not this skill.
- The caller wants to change a tool's behavior in response to a real failure / regression but has not yet attached the failing PR / WI / comment — ask for it first; the bug-fix path of `update` requires evidence.

## Inputs

This skill is its own entry point: `/tool-dev <action> <name> [user request text]`. Resolve these before anything else:

<!-- include: toolkit-root-resolution.md --> Unbuilt source copy (the build replaces this line): if you are running this skill from this file, not reading it to edit or review it, the toolkit runtime is not in use. STOP and tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root).

- `toolkit-root` — resolved as above. The skill threads this value to every subagent so each one can locate its `{toolkit-root}/skills/tool-dev/...` references at runtime.
- `action` — `create` | `update` | `review`; reject anything else.
- `name` — tool name.
- `user request text` — the freeform sentence after `/tool-dev <action> <name>`, plus any PR / WI / comment the user attached (used by the Confirm Design Gate to classify update intent, not the `action` word alone).

## **WARNING**: Run Every Step

**Run every step of the chosen action's list below, in order (For "create": 6 steps; For "update": 6 steps; For "review": 7 steps).** The task is done only when every step has run or its condition did not apply — for "update" that includes the open PR of step 6 — so do not stop after the last code edit. A todo list is optional: keep one when it helps or the user asks for it, but no step waits on it, and every gate applies whether or not you track it.

## Rules

- **No wildcard tools** — always specify exact tool names, never use `*`
- **Recipe glue = Node script, not inline shell** — deterministic multi-step glue in a recipe file (git orchestration, JSON shaping, file scaffolding) goes in a committed `scripts/<name>.mjs` run as `node "{toolkit-root}/scripts/<name>.mjs" …`, NOT an inline `pwsh`/`bash` block in the markdown. Inline shell in recipes breaks on cross-platform quoting/escaping and can't be tested; Node is the guaranteed runtime (preflight). Single host commands (`git --no-pager …`) stay inline; anything with a loop / branch / multi-command sequence becomes a script. LLM judgment stays in markdown — only deterministic glue moves to the script. The built recipe gate fails on multi-step inline shell in recipe files; opt out an intentional inline block with `<!-- lint-recipes: allow <reason> -->` on the line above the fence.
  Pass explicit positional source paths for the actual repo or files being edited; the runtime location is not the scan target. From a consumer root editing mounted L1, run `node "{toolkit-root}/scripts/lint-recipes.mjs" .copilot-toolkit/.github`; for self-hosted toolkit source, run `node "{toolkit-root}/scripts/lint-recipes.mjs" .github` from the toolkit root; for a consumer's own tools, run `node "{toolkit-root}/scripts/lint-recipes.mjs" .github` from that consumer root. Adjust the positional paths for other edited mounts. A no-argument invocation scans only the cached runtime; do not rebuild to gate source edits. This recipe gate does not impose upstream host-marker policy on consumers.
- **Helper scripts default to Node** — a new committed `scripts/` helper is a `.mjs` run via `node`, not a `.ps1`/`.sh`, UNLESS it must run before Node is guaranteed or needs a shell-native capability with no reasonable Node equivalent. Prefer Node; when you pick PowerShell/bash, state the reason in the script header.
- **Extend, don't fork** — when a `scripts/` helper in the repo you are working on needs new behavior, add a switch or parameter to the existing one. Never land `<name>-v2`, `<name>-new`, `<name>-<YYYY-MM>`, or `backfill-<id>` as a permanent helper; one-shot work goes to a scratch dir, never into `scripts/`.
- **Entry point = user-invocable skill** — a slash command is a skill that does not set `user-invocable: false`; its `SKILL.md` resolves its own input (Step 0) and contains all runtime instructions. Do not add `.prompt.md` files: the Copilot harness does not load them. Never load a design document at runtime from the tool's own entry. Design rationale is not a shipped file: it lives in the commit that made the change and in the issue that motivated it.
- **Context budget = main-agent steady-state, not file LOC.** A 200-line reference loaded only by one subagent ≪ a 30-line block inlined in main-agent workflow that re-enters context every turn. Optimize for "main-agent free ctx in mid/late execution", not for total LOC.
- **File size budgets** (split by load site):
  - **Main-agent-loaded** (prompt, workflow main file, on-every-run): prompt ~80, workflow ~120. **Strict** — exceeded = split.
  - **Subagent-loaded / on-demand** (reference, rules, anti-patterns, decision tables, schemas): no hard limit — fresh window per dispatch. Budget by readability instead.
- **Anti-patterns / rules / catalogs live in separate files** — NEVER inline anti-pattern catalogs, smell lists, or rule sets into a main-agent-loaded workflow or prompt. They go in `<skill>/anti-patterns/*.md` or `rules.md` and are loaded by subagents (or by the main agent on explicit step-scoped trigger).
- **Least-privilege tools** — each agent file declares only needed tools (skills cannot declare tools).
- **External-endpoint integration (runtime ≠ metadata)** — adding or changing an external endpoint the agent must reach (new Kusto cluster / database, new ADO org, new ICM tenant, new service) requires, in the same commit:
  1. A working runtime path — the script or CLI call the recipe runs against the endpoint (for example `scripts/ado-rest.mjs` with the new `--org`, or `scripts/kusto-rest.mjs` with the new `--cluster`), and the credential it needs. A consumer may reach its own endpoints through an MCP server it configures; toolkit tools do not ship, name or require one.
  2. Whatever restricts the consuming agent, updated to allow that path (for example its `tools:` frontmatter).
  3. The registry / reference doc — point to the endpoint.
  Registry metadata alone is **not** enough — without a runtime path the agent cannot reach the endpoint. Self-check: "If I asked a fresh agent to act on this new metadata, would it have a working call?" — if no, layer 1 or 2 is missing.
- **Extensibility gate (two triggers)**:
  1. Before creating a new knowledge file: will it grow? Open-ended + subset access -> directory + index from start.
  2. **IF a tool already has 3+ files under a workflow / skill dir (flat) AND you are adding another → must restructure into a subdir first.** Flat accumulation is the #1 source of tool-dir drift.
- **Restructure = verify** — inventory -> create new -> slim old -> verify references -> dedup -> budget check
- **Reference loading** — inline <=10 lines; step-scoped (not upfront); `IF <condition> -> read <file>`; no circular refs; max depth = 5

## Subagent Delegation

For "create": delegate **research** (scan existing tools for overlap, check naming conflicts) to a subagent before creating files.

For "review": delegate these in parallel as subagents:
- Frontmatter validation (syntax, invocation flags, agent `tools` lists)
- Context & workflow design (reference scoping, component budgets, subagent isolation, loading efficiency)
Then synthesize subagent findings into a single review report.

## For "create":

1. Use a subagent to research: scan workspace for naming/scope conflicts with existing tools
2. **System analysis before tooling** — IF the tool interacts with an existing codebase or system:
   - Map the architecture: data flow, auth chain, DI boundaries, interface seams
   - Identify the minimal intervention point (e.g., a single interface to swap) before designing a full reimplementation
   - Verify outputs: if the target system can swallow exceptions (NoThrow, catch-all), plan explicit verification
   - Never plan to modify product/submodule code when the user asked for an independent tool
3. **Extensibility gate**: IF creating knowledge file (catalogs, rules, patterns) → read [context-engineering.md](./context-engineering.md), assess growth trajectory, pick structure
4. **Context design brief** — list workflow overview, each component (prompt, references, subagents) with estimated size and load timing, total context budget, design rationale and purpose. Carry the brief into the commit message and the motivating issue; it is not persisted in a shipped file. IF references/subagents involved → read [context-engineering.md](./context-engineering.md) + [subagent-design.md](./subagent-design.md) as design basis.
5. Create implementation — use `{toolkit-root}/templates/template-skill/SKILL.md` (entry points and workflows) or `{toolkit-root}/templates/_template.agent.md` (subagents) as starting point. Respect file size budgets. IF this edit states a fact → run the Single-Sourcing Check in [context-engineering.md](./context-engineering.md)
6. IF any existing files overlap with the new tool → run Restructure Verification Checklist

## For "update":

1. Branch, then read: so that the design and the edits see the current target, first branch the repo that holds the tool's files (`<repo-path>`) from its fetched target `<branch>` (the registry's, as in step 6), adding `--resume` when this run resumes the same update or answers review feedback on its open PR (then `<feature-branch>` is the PR's branch): `node "{toolkit-root}/scripts/feature-branch.mjs" --repo-path <repo-path> --target <branch> --branch <feature-branch>`. On a non-zero exit, STOP and show the user its output, which says what stopped it. Then read the tool's entry point — its skill's `SKILL.md`. Read any further file only at the step that needs it.
2. **Context impact** — describe what changes, purpose, impact on context pressure (which components change size, does loading pattern change). IF references/workflows/subagents affected → read [context-engineering.md](./context-engineering.md).
3. **Confirm Design Gate** — read [update-design-gate.md](./update-design-gate.md) and follow it exactly. IF Bug-fix: HARD STOP, no edits, end turn. IF Polish: print the polish line and proceed to step 4.
4. Make changes — check file size budgets after edit; split if exceeded. IF this edit states a fact → run the Single-Sourcing Check in [context-engineering.md](./context-engineering.md)
5. IF restructuring (splitting files, moving content) → run Restructure Verification Checklist
6. **MANDATORY PR check-in** — commit on the step 1 branch, push it with `git -C <repo-path> push -u origin <feature-branch>` (it has no upstream yet), create PR via the consumer's configured PR-creation mechanism (review feedback on an open PR: the push updates that PR). Take repo / branch / project / org from the consumer's registry — do NOT hard-code them. IF PR creation fails (auth / tenant mismatch): print a manual URL built from the registry values and stop. Reaching the end of step 6 without an open PR = task NOT done.

## For "review":

1. Read the tool's entry point — its skill's `SKILL.md`. The subagents in step 2 read the rest; do not front-load it here.
2. Delegate in parallel via subagents:
   - Frontmatter validation (syntax, invocation flags, agent `tools` lists)
   - Context & workflow design (reference scoping, component budgets, loading efficiency)
3. Synthesize subagent findings into a findings list. **Verify factual claims** — main agent must spot-check subagent line counts and assertions (e.g., run terminal line count) before accepting findings.
4. **Root-cause & fix trade-off** — delegate to a subagent: for each finding, return (a) root cause: rule missing / ambiguous / not applied, (b) 2-3 fix options with trade-offs, (c) recommendation. Main agent reviews and picks fixes (ask user if ambiguous).
   - **Before removing "duplication"**: check `git log -p` on the file for prior review fixes that intentionally added this content. If found, it is intentional redundancy — do NOT remove without user confirmation.
5. **Dedup against history** — `git log -p` the tool's files to check whether any finding was reported in a previous review round but not actually fixed. Flag as recurring.
6. Suggest missing test cases
7. **Run tests** (manual only) — test execution requires human interaction; suggest which tests to run but do not treat as required verification

After review, user can run `/tool-dev update` to implement agreed fixes.

## References

- [context-engineering.md](./context-engineering.md) — file size budgets, extensibility assessment, chunking by access pattern, restructure verification, reference loading rules.
- [subagent-design.md](./subagent-design.md) — when to use subagents, agent file structure, design principles, context budgets, reference isolation, orchestration patterns.
- [update-design-gate.md](./update-design-gate.md) — Confirm Design Gate for the `update` flow (Bug-fix vs Polish classification).
