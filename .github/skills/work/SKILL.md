---
name: work
description: Daily dev workflow for Feature & Bug fix with tracked-item integration (ADO Work Item / GitHub Issue, registry-selected). Drives input → analyze/design → [confirm] → implement (via spec + work-implementer subagent) → test → PR. Use when asked to start work on an issue, fix a bug, build a feature, or otherwise carry a tracked item end-to-end. Host-agnostic body; tracker-specific recipes (getItem / createItem / linkPR / commit-message suffix / PR-description link) come from a provider file under providers/.
argument-hint: "[tracked-item URL or id | repo + request]"
---

# Work

Daily dev: Feature & Bug fix with tracked-item integration. Host-agnostic body; tracker-host-specific recipes (URL format, getItem / createItem / addChildren / linkPR / commit-message suffix / PR-description link) come from a provider file under [providers/](./providers/).

## When to use this skill

- The caller says "start work on <id>", "fix bug <id>", "build feature <id>", or runs `/work <input>`.
- The consumer has a registry entry for the repo containing an `issue-tracker` field (`ado` / `github` / future hosts). If missing, default to `ado` for back-compat.

When NOT to use it:

- The repo is not present in the consumer's registry — ask the caller to onboard it via `/onboard-repo` first.
- The caller only wants to read / explore an item without starting work — answer directly or use an explorer; this skill assumes intent to drive a tracked item to PR.

## Inputs

`/work <input>` — `<input>` is a tracked-item URL or id, a natural-language repo selector (e.g. `repo-name fix the foo bug`), or empty (walk the user through repo / item selection). Step 0 resolves:

- `toolkit-root` — the toolkit runtime directory resolved in Step 0. The skill threads this value to every subagent so each one can locate its `{toolkit-root}/skills/work/...` references at runtime.
- `itemId` — numeric tracker id, OR `null` when no id was given.
- `repo` — repo name as it appears in the consumer's `.github/prompts/workflows/registry/index.md` (resolved from the item area-path / labels, or from cwd when `itemId` is null).
- Registry metadata for that repo: `path`, `build`, `frameworks`, `coding-standards`, `feature-gating`, `kusto`, `issue-tracker` (default `ado`), `incident-source` (optional), `publish-design` (optional, default `false`; `true` posts the confirmed design to the tracked item, see [shared.md](./shared.md) Implement step 1), `reviewers` (optional; requested on the PR, see `steps/pr.md` PR).

## Quick Reference

| Item | Value |
| ---- | ----- |
| Skill version | `v1.14` (skill conversion of work tool v2.x; closure validators shipped in v1.1; own `/work` entry in v1.2; ADO over REST in v1.3; harness-neutral tool wording in v1.4; spec under `tmp/work` and opt-in design publication in v1.5; shipped terminal rules for `work-implementer` in v1.6; `coding-standards` entries are paths in v1.7; `task` routing, Estimate & Split in the phase table, the registry commit convention, the self-hosting build handoff and fixed `Terminal rules` values in v1.8; one bound on fix rounds, auto-bounce and user decision together, in v1.9; one `toolkit-root` test and a not-built STOP in the source copy in v1.10; the main-agent test run on the final tree, the standards read in the implementer summary, the PR title rule, the registry review request and a depth the request fixes in v1.11; the same text split into `rules/analysis.md`, `steps/spec-template.md`, `steps/pr.md` and `steps/kusto.md` to fit the line budget in v1.11.1; a recording URL in the PR description only when the `pr-template` or the registry entry asks for one, and the closure gate and fix-round bound moved to `steps/closure-gate.md` to fit the line budget, in v1.12; evidence scripts in the working dir before a confirm gate, read-only explorers, review rounds after the PR (`steps/review-round.md`), the build check while the runtime is in use, and an unattended PR step in v1.13; unattended confirm gates, the feature branch from the fetched target before the first edit, and agent selection by name in v1.14) |
| Working dir | `tmp/work/{itemId}/` holds every working file of an item: `spec.md`, the implementation spec (main agent writes, `work-implementer` and the closure validators read, fix-round notes accumulate in it), the closure sections `50-direction.md` + `51-detail.md` (validators write, main agent reads), the working-tree snapshots and `diff.txt` that record what the implementer changed, request bodies such as `pr-description.md`, and any scratch script the main agent writes to gather evidence (MANDATORY table below). `tmp/work/` self-ignores: before the first write under it, create `tmp/work/.gitignore` containing `*` if it is missing, so none of these files is ever committed and the consumer needs no root `.gitignore` entry. The record that outlives the session is the tracked item: with `publish-design: true` the confirmed design is posted there. |
| Providers | [providers/ado.md](./providers/ado.md), [providers/github.md](./providers/github.md). Add a new file under `providers/` for new hosts; no workflow edits required. |
| Subagents | `.github/agents/work-architect-explorer.agent.md` (Analyze · Medium/Full) · `.github/agents/work-impact-tracer.agent.md` (Analyze Full · RCA Deep) · `.github/agents/work-rca-tracer.agent.md` (RCA Standard/Deep) · `.github/agents/work-implementer.agent.md` (post-confirm Implement) · `.github/agents/work-closure-direction-validator.agent.md` + `.github/agents/work-closure-detail-validator.agent.md` (post-implement closure, parallel). Pick each agent by its `name`, which the harness may show in another form: an installed plugin prefixes it (`copilot-toolkit:work-implementer`), and VS Code can list the agent under a generated ID such as `vscode-agent-<hash>`, with the name only at the start of its description. <!-- Same sentence in pr-review/SKILL.md Quick Reference: each skill's main agent reads only its own SKILL.md. --> |

## Input Resolution (Step 0)

This skill is its own entry point; run Step 0 before anything else.

<!-- include: toolkit-root-resolution.md --> Unbuilt source copy (the build replaces this line): if you are running this skill from this file, not reading it to edit or review it, the toolkit runtime is not in use. STOP and tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root).

1. Parse the input ID / URL via `node "{toolkit-root}/scripts/parse-input.mjs" "<input>"`.
2. Read `.github/prompts/workflows/registry/index.md` to match the repo. IF the input is a tracked-item id and no direct repo match: fetch item details via the resolved provider, match `area-path` (ADO) or `github-label` (GitHub) against registry entries.
3. Read `.github/prompts/workflows/registry/<matched-repo>.md` for full metadata.
4. **Resolve issue-tracker provider** — read the entry's `issue-tracker` field (default `ado`). Load [providers/{issue-tracker}.md](./providers/) once per session — every later step's `getItem` / `createItem` / `addComment` / `linkPR` / commit-message-suffix / PR-description-link call resolves via this provider, not the workflow body.
5. **Resolve incident-source (bug only, optional)** — IF the entry declares `incident-source: <path>`, the main agent loads that file at the start of `bugfix.md` Step 1. Path is relative to `.github/prompts/`. Consumer-owned; upstream never authors one.
6. IF the entry has `monorepo = true`: resolve service (match item area-path / labels against the Services table; fall back to `default-service`). Scope code search to `<service-path>/` + `src/Shared/`; scope build to `<service-path>/`.

## On Start

1. Call provider `getItem(itemId)` — returns `{ title, body, type, parentId, attachments[], comments[] }`. ADO provider expands relations under the hood; GitHub provider derives the parent from task-list checkboxes. See [providers/{active}.md](./providers/).
2. Review `attachments[]` for specs / screenshots / repro files.
3. Determine type from the provider's mapping: `feature`, `bug` or `task`. A `task` takes the Feature workflow.
4. Read the matching workflow file + shared steps:
   - Feature: [feature.md](./feature.md) + [shared.md](./shared.md)
   - Bug: [bugfix.md](./bugfix.md) + [shared.md](./shared.md)
5. Work through the phases below in order, one at a time.

## Phases (in order, never skip)

The work is finished when the PR phase is done (PR created and linked) and every gate below has passed. A change for a PR review finding after that is a review round, made only on request (`steps/review-round.md`). A todo list is optional: keep one when it helps or the user asks for it, but no step waits on it, and every gate applies whether or not you track it.

| Workflow | Phases |
| -------- | ------ |
| Feature  | Understand → Analyze & Design → [Review Confirm] → Estimate & Split → (Feature Gating, if repo has it) → Implement → Test → PR |
| Bugfix   | Gather Info → Root Cause Analysis → [Confirm RCA] → Fix Design → [Confirm Fix] → (Feature Gating, if repo has it) → Implement → Test → PR |

## **MANDATORY**: Subagent dispatch before any write op

<!-- layer 4 (toolkit #24): the main agent dispatches subagents instead of writing outside tmp/work/ before a confirm gate, and instead of editing code after it. This table owns the rule; the phase files point here. -->

**Self-check before EVERY file-write call** (any tool call that creates or edits a file outside `tmp/work/`, which holds the item's working dir and the `.gitignore` that keeps it out of git):

| Phase | Depth | Required action |
| ----- | ----- | --------------- |
| Pre-confirm (Analyze / RCA / Fix-Design) | Light | inline OK |
| Pre-confirm | Medium / Standard | dispatch `work-architect-explorer` (feature) or `work-rca-tracer` (bug) |
| Pre-confirm | Full / Deep | dispatch above **+** `work-impact-tracer` in parallel |
| Post-confirm (Implement) | Light | inline OK (one-line typo / single-value config) |
| Post-confirm | Medium / Full / Standard / Deep | write spec to `tmp/work/<item-id>/spec.md` and publish it when `publish-design` is on ([shared.md](./shared.md) Implement step 1), take the working-tree snapshots ([shared.md](./shared.md) Implement step 2), dispatch `work-implementer`. Main agent does NOT edit code. |

The pre-confirm explorers stop the main agent from patching the symptom layer. The post-confirm implementer stops the main agent's context from filling with file reads / multi-edit hunks / build output once design is frozen. PR creation, commit message, and tracked-item updates stay with the main agent. `tmp/work/` is exempt at every phase because nothing in it ships: besides the spec and request bodies, the working dir may hold a scratch script you write to gather evidence (for example, one that runs the current code on sample input), as long as the script edits no file outside `tmp/work/`.

**Post-implement closure validation is mandatory too, but it is NOT in the table
above**: its trigger is `work-implementer` returning `overall: complete` or
`overall: partial`, not a file-write call. [shared.md](./shared.md) Implement step 3
owns it, and [closure-validation.md](./closure-validation.md) holds the contract.

### Depth changes and subagent fidelity

How a recorded depth may change (downgrades, a depth the request fixes) and how
each confirm-gate artifact cites its subagent source are owned by
`rules/analysis.md`, which feature.md §2.1 and bugfix.md §2.1 read before recording
the depth.

## Rules

- Skill body and all files in this directory are HOST-AGNOSTIC. Any tracker-specific recipe (URL format, fetch / create / link, commit-message suffix) belongs in `providers/<name>.md`, never in `feature.md` / `bugfix.md` / `shared.md` / `steps/` / `rules/` / `anti-patterns/`.
- Subagents under `{toolkit-root}/agents/work-*.md` read this skill's files via `{toolkit-root}/skills/work/...` paths (where `{toolkit-root}` is the path Step 0 resolved). When moving files inside this skill, update the subagent path refs.
- This skill declares no `tools`; the session's tool policy applies.
- The workflow body never names a specific incident system (ICM / OpsGenie / etc.). Consumers wire one in via the optional `incident-source` registry field; the bugfix workflow loads that consumer-owned file when present.

## References

- [feature.md](./feature.md) — Feature workflow: Understand → Analyze & Design → [Review Confirm] → Estimate & Split.
- [bugfix.md](./bugfix.md) — Bug workflow: Gather → RCA → [Confirm RCA] → Fix Design → [Confirm Fix].
- [shared.md](./shared.md) — Feature Gating Decision → spec (template in `steps/spec-template.md`) → Implement dispatch; Test → PR in `steps/pr.md`; a requested change after the PR in `steps/review-round.md`.
- `rules/analysis.md` — depth changes and subagent fidelity; read at feature.md / bugfix.md §2.1.
- [closure-validation.md](./closure-validation.md) — post-implement closure validation: the snapshot diff and the dispatch inputs; it sends you on to `steps/closure-gate.md` for the section-file reads, the auto-bounce / surface-to-user gate and the bound on fix rounds.
- [providers/_index.md](./providers/_index.md) — issue-tracker provider contract (8 ops + registry shape + incident-source plugin slot).
- [anti-patterns/design.md](./anti-patterns/design.md) — design anti-patterns (DAP-01..08); subagent-loaded only, main agent never reads.
