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
- Registry metadata for that repo: `path`, `build`, `frameworks`, `coding-standards`, `feature-gating`, `kusto`, `issue-tracker` (default `ado`), `incident-source` (optional), `publish-design` (optional, default `false`; `true` posts the confirmed design to the tracked item, see [shared.md](./shared.md) Implement step 1).

## Quick Reference

| Item | Value |
| ---- | ----- |
| Skill version | `v1.6` (skill conversion of work tool v2.x; closure validators shipped in v1.1; own `/work` entry in v1.2; ADO over REST in v1.3; harness-neutral tool wording in v1.4; spec under `tmp/work` and opt-in design publication in v1.5; shipped terminal rules for `work-implementer` in v1.6) |
| Working dir | `tmp/work/{itemId}/` holds every working file of an item: `spec.md`, the implementation spec (main agent writes, `work-implementer` reads, auto-bounce notes accumulate in it), the closure sections `50-direction.md` + `51-detail.md` (validators write, main agent reads), the working-tree snapshots and `diff.txt` that record what the implementer changed, and request bodies such as `pr-description.md`. `tmp/work/` self-ignores: before the first write under it, create `tmp/work/.gitignore` containing `*` if it is missing, so none of these files is ever committed and the consumer needs no root `.gitignore` entry. The record that outlives the session is the tracked item: with `publish-design: true` the confirmed design is posted there. |
| Providers | [providers/ado.md](./providers/ado.md), [providers/github.md](./providers/github.md). Add a new file under `providers/` for new hosts; no workflow edits required. |
| Subagents | `.github/agents/work-architect-explorer.agent.md` (Analyze · Medium/Full) · `.github/agents/work-impact-tracer.agent.md` (Analyze Full · RCA Deep) · `.github/agents/work-rca-tracer.agent.md` (RCA Standard/Deep) · `.github/agents/work-implementer.agent.md` (post-confirm Implement) · `.github/agents/work-closure-direction-validator.agent.md` + `.github/agents/work-closure-detail-validator.agent.md` (post-implement closure, parallel). When the toolkit runs as an installed plugin, agent names carry the plugin prefix, for example `copilot-toolkit:work-implementer`. |

## Input Resolution (Step 0)

This skill is its own entry point; run Step 0 before anything else.

0. Resolve `toolkit-root`, the toolkit runtime directory (it contains `plugin.json`, `skills/`, `agents/`, `scripts/` and `templates/`): (1) the directory two levels above this skill's own directory, when it contains `scripts/` (an installed plugin, or a runtime read in place); else (2) `.copilot-toolkit/build` in the workspace (submodule mount); else (3) `build` (self-hosted toolkit checkout). If none contains `plugin.json`, STOP: the runtime is not built; tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root). Consumer-owned paths stay relative to the caller cwd.
1. Parse the input ID / URL via `node "{toolkit-root}/scripts/parse-input.mjs" "<input>"`.
2. Read `.github/prompts/workflows/registry/index.md` to match the repo. IF the input is a tracked-item id and no direct repo match: fetch item details via the resolved provider, match `area-path` (ADO) or `github-label` (GitHub) against registry entries.
3. Read `.github/prompts/workflows/registry/<matched-repo>.md` for full metadata.
4. **Resolve issue-tracker provider** — read the entry's `issue-tracker` field (default `ado`). Load [providers/{issue-tracker}.md](./providers/) once per session — every later step's `getItem` / `createItem` / `addComment` / `linkPR` / commit-message-suffix / PR-description-link call resolves via this provider, not the workflow body.
5. **Resolve incident-source (bug only, optional)** — IF the entry declares `incident-source: <path>`, the main agent loads that file at the start of `bugfix.md` Step 1. Path is relative to `.github/prompts/`. Consumer-owned; upstream never authors one.
6. IF the entry has `monorepo = true`: resolve service (match item area-path / labels against the Services table; fall back to `default-service`). Scope code search to `<service-path>/` + `src/Shared/`; scope build to `<service-path>/`.

## On Start

1. Call provider `getItem(itemId)` — returns `{ title, body, type, parentId, attachments[], comments[] }`. ADO provider expands relations under the hood; GitHub provider derives the parent from task-list checkboxes. See [providers/{active}.md](./providers/).
2. Review `attachments[]` for specs / screenshots / repro files.
3. Determine type from the provider's mapping: `feature` or `bug`.
4. Read the matching workflow file + shared steps:
   - Feature: [feature.md](./feature.md) + [shared.md](./shared.md)
   - Bug: [bugfix.md](./bugfix.md) + [shared.md](./shared.md)
5. Work through the phases below in order, one at a time.

## Phases (in order, never skip)

The work is finished when the PR phase is done (PR created and linked) and every gate below has passed. A todo list is optional: keep one when it helps or the user asks for it, but no step waits on it, and every gate applies whether or not you track it.

| Workflow | Phases |
| -------- | ------ |
| Feature  | Understand → Analyze & Design → [Review Confirm] → (Feature Gating, if repo has it) → Implement → Test → PR |
| Bugfix   | Gather Info → Root Cause Analysis → [Confirm RCA] → Fix Design → [Confirm Fix] → (Feature Gating, if repo has it) → Implement → Test → PR |

## **MANDATORY**: Subagent dispatch before any write op

**Self-check before EVERY file-write call** (any tool call that creates or edits a file):

| Phase | Depth | Required action |
| ----- | ----- | --------------- |
| Pre-confirm (Analyze / RCA / Fix-Design) | Light | inline OK |
| Pre-confirm | Medium / Standard | dispatch `work-architect-explorer` (feature) or `work-rca-tracer` (bug) |
| Pre-confirm | Full / Deep | dispatch above **+** `work-impact-tracer` in parallel |
| Post-confirm (Implement) | Light | inline OK (one-line typo / single-value config) |
| Post-confirm | Medium / Full / Standard / Deep | write spec to `tmp/work/<item-id>/spec.md` and publish it when `publish-design` is on ([shared.md](./shared.md) Implement step 1), take the working-tree snapshots ([shared.md](./shared.md) Implement step 2), dispatch `work-implementer`. Main agent does NOT edit code. |

The pre-confirm explorers stop the main agent from patching the symptom layer. The post-confirm implementer stops the main agent's context from filling with file reads / multi-edit hunks / build output once design is frozen. PR creation, commit message, and tracked-item updates stay with the main agent.

**Post-implement closure validation is mandatory too, but it is NOT in the table
above** — its trigger is `work-implementer` returning `overall: complete` or
`overall: partial`, not a file-write call. Once the implementer reports done,
dispatch
`work-closure-direction-validator` and `work-closure-detail-validator` in a single
parallel block before acknowledging to the user. Contract, inputs, and the
auto-bounce / surface-to-user gate live in
[closure-validation.md](./closure-validation.md).

### Classification is sticky

Once a phase's depth is recorded (feature.md §2.1 / bugfix.md §2.1), it MUST NOT
be silently downgraded to skip the corresponding subagent dispatch:

- Medium → Light, Standard → Light, Full → Medium, Deep → Standard: each requires
  an **explicit user-visible note** of the form "downgrading <phase> from <X> to
  <Y> because <reason>" plus **explicit user agreement** before proceeding.
- "It turns out to be simpler than I first thought" is the most common rationalisation
  for an unsafe downgrade. Under context pressure, what looks simple to the main
  agent is usually a missed seam the subagent would have found.
- Upgrading (Light → Medium, Medium → Full, etc.) is always free and does not
  require permission — escalate without asking.

Self-check: if your next planned action is "inline edit because actually this is
Light", and the recorded classification is not Light, **STOP** and either dispatch
the subagent the recorded depth requires, or surface the downgrade request to the
user with reason.

## Rules

- Skill body and all files in this directory are HOST-AGNOSTIC. Any tracker-specific recipe (URL format, fetch / create / link, commit-message suffix) belongs in `providers/<name>.md`, never in `feature.md` / `bugfix.md` / `shared.md` / `anti-patterns/`.
- Subagents under `{toolkit-root}/agents/work-*.md` read this skill's files via `{toolkit-root}/skills/work/...` paths (where `{toolkit-root}` is the path Step 0 resolved). When moving files inside this skill, update the subagent path refs.
- This skill declares no `tools`; the session's tool policy applies.
- The workflow body never names a specific incident system (ICM / OpsGenie / etc.). Consumers wire one in via the optional `incident-source` registry field; the bugfix workflow loads that consumer-owned file when present.

## References

- [feature.md](./feature.md) — Feature workflow: Understand → Analyze & Design → [Review Confirm].
- [bugfix.md](./bugfix.md) — Bug workflow: Gather → RCA → [Confirm RCA] → Fix Design → [Confirm Fix].
- [shared.md](./shared.md) — Feature Gating Decision → spec template → Implement dispatch → Test → PR.
- [closure-validation.md](./closure-validation.md) — post-implement closure validation: dispatch inputs, section-file reads, auto-bounce / surface-to-user gate.
- [providers/_index.md](./providers/_index.md) — issue-tracker provider contract (8 ops + registry shape + incident-source plugin slot).
- [anti-patterns/design.md](./anti-patterns/design.md) — design anti-patterns (DAP-01..08); subagent-loaded only, main agent never reads.
