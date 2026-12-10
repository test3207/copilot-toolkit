---
name: pr-review
description: Review a pull request for code quality, corner cases, regression risk, design approach, and host-specific anti-patterns. Dispatches four parallel review subagents (logic, impact, quality, design), validates Medium+ findings, assembles a sectioned review.md, a machine-readable review.json and a curated PR comment, and posts the comment via the matched provider (ADO / GitHub). Use when asked to review a PR, check a PR for issues, or analyze a pull request before merge.
argument-hint: "review pr <id or URL> [--auto | --confirm | --skip-post] [--clean | --with-comments] | my prs"
---

# PR Review

Review a pull request end-to-end. Host-agnostic body; PR-host-specific recipes (URL format, fetch / post, auto-link rules) come from a provider file under [providers/](./providers/).

## When to use this skill

- The caller says "review pr <id>", "review this PR", "check PR !123", etc., or runs `/pr-review review pr <id>` / `/pr-review my prs`.
- The repo context resolves either way: a registry entry matched it (**registry mode**), OR Step 0 derived it from the git remote + optional `.github/pr-review.json` (**derive mode**). Both yield a `repoContext` with a `pr-platform` field (defaults to `ado` for back-compat).

When NOT to use it:

- Neither resolution path produced a repo context — the git remote host is unsupported (`platform == unknown`) AND no registry entry / `.github/pr-review.json` exists. Ask the caller to add one.
- The PR URL names a repository that no registry entry matches and that is not the checkout the review runs in. Derive mode cannot review it; ask the caller to register it or to run the review from its checkout.

## Inputs

`/pr-review review pr <id or URL> [--auto | --confirm | --skip-post] [--clean | --with-comments]` reviews one PR; `/pr-review my prs` lists the caller's open PRs (see [my prs](#my-prs)). Step 0 resolves:

- `toolkit-root` — the toolkit runtime directory resolved in Step 0. The skill threads this value to every subagent so each one can locate its `{toolkit-root}/skills/pr-review/...` references at runtime.
- `prId` — numeric PR id.
- `repo` — repo name (from the matched registry entry in registry mode, or `repoName` from the derived git remote in derive mode).
- `repoContext` — identical shape in both modes: `path`, `targetBranch`, `pr-platform`, `repo-guid` (if ADO), coding-standards list (registry list or `.github/pr-review.json`, else language-autodetected; resolved to paths in [steps/analyze.md](./steps/analyze.md) Step 6), anti-pattern allowlist, design-docs list (registry list or `.github/pr-review.json`, else `none registered`; resolved against the PR-head worktree in the same Step 6).
- `post-mode` — `confirm` (default) | `auto` | `skip`, via `scripts/pr-review-config.mjs` (Step 0 step 6); gates Step 9.2.
- `prior-comments` — `read` (default) | `ignore` (clean mode, `--clean`), via the same script; gates Step 2. Use `ignore` on a heavily iterated PR whose comment history would crowd the context. `--with-comments` reads the comments for one run when `config.json` says `ignore`.

## Quick Reference

| Item | Value |
| ---- | ----- |
| Tool name | `pr-review` |
| Tool version | `v3.24.0` |
| Working dir | `pr-review/{repo}/{prId}/sections/*.md` per-section files; `pr-review/{repo}/{prId}/review.md` is the terminal-concat artifact; `pr-review/{repo}/{prId}/review.json` is the machine-readable result (verdict, metrics, Action Items) a caller or agent reads instead, also hidden at the top of the posted comment; the persisted diff is `pr-review/{repo}/{prId}/diff.txt`. All OUTPUT lives under `pr-review/`, which the skill self-ignores via a generated `pr-review/.gitignore` (`*`) on first run -- portable, needs no consumer root `.gitignore` or sync. The PR source branch is checked out into an isolated, SEARCHABLE worktree at a new leaf `pr-review-worktree/{repo}/{prId}/<UTC yyyyMMddHHmmss>-<4 hex>/` per run (Step 3, via `scripts/pr-review-worktree.mjs`) -- a SEPARATE, NON-ignored tree so workspace search tools reach it directly. Deleting it is best effort: a leftover that cannot be deleted is hidden by a leaf `.gitignore`, and a later setup deletes it (the same PR's next review at once, any review after 24 hours). Reviews never mutate the user's working tree and reviews of different PRs run in parallel. Every git call runs against `{repoContext.path}` (`git -C`), so the reviewed repo may be the workspace root (plugin mode) or a submodule (L2 mode). |
| Providers | [providers/ado.md](./providers/ado.md), [providers/github.md](./providers/github.md). Add a new file under `providers/` for new hosts, plus its credential probe in `scripts/preflight.mjs`; no workflow edits required. |
| Subagents | `.github/agents/pr-logic-reviewer.agent.md` (7a) · `.github/agents/pr-impact-analyzer.agent.md` (7b) · `.github/agents/pr-quality-checker.agent.md` (7c) · `.github/agents/pr-design-reviewer.agent.md` (7d) · `.github/agents/pr-finding-validator.agent.md` (7e). |

<!-- include: agent-selection.md -->

## Input Resolution (Step 0)

This skill is its own entry point; run Step 0 before anything else.

<!-- include: toolkit-root-resolution.md --> Unbuilt source copy (the build replaces this line): if you are running this skill from this file, not reading it to edit or review it, the toolkit runtime is not in use. STOP and tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root).

Then resolve the repo context. Two modes, one output shape (`repoContext`):

0. If the input is `my prs`, run [my prs](#my-prs) now instead of steps 1-6.
1. Parse the input ID / URL via `node "{toolkit-root}/scripts/parse-input.mjs" "<input>"`.
2. **Registry-first**: read `.github/prompts/workflows/registry/index.md` and try to match the repo. If matched, read `.github/prompts/workflows/registry/<matched-repo>.md` for full metadata → `repoContext` (registry mode; unchanged behavior).
3. **Derive-fallback** (only when no registry index exists, or no entry matches): build `repoContext` at runtime — `node "{toolkit-root}/scripts/derive-repo-context.mjs" "$(git --no-pager remote get-url origin)" "<input>"` for `{ platform, org/project/repoName | owner/repoName }`. Derive mode reviews only the checkout it runs in: if the output has `mismatch: true` (exit code 3), the input URL names another repository, so STOP and show its `message`. Do not clone that repository or review it from elsewhere. Otherwise set `pr-platform` = derived `platform`, `repo` = `repoName`, `path = .`; then read [config/pr-review-json.md](./config/pr-review-json.md) and merge any `.github/pr-review.json` fields it describes; auto-detect coding-standards / anti-pattern language packs from the diff (see [steps/analyze.md](./steps/analyze.md) Step 6). If `platform == unknown` and no config file supplies one, STOP.
4. Read `repoContext.pr-platform` (default `ado`). Load [providers/{pr-platform}.md](./providers/) — every PR-host-specific recipe (fetch, post, URL format, auto-link rules) comes from this file. The workflow body is host-agnostic.
5. **Preflight + access method**: run `node "{toolkit-root}/scripts/preflight.mjs" --platform {pr-platform}`. ADO always uses REST; for GitHub resolve `gh-access` = `.github/pr-review.json` override else the report's `access.recommended`. A missing hard dep (node / git, or the platform credential `az`/`gh`) STOPS with remediation -- there is no offline mode. See [providers/{pr-platform}.md](./providers/) → `accessMethods`.
6. **Post-mode**: translate a command flag `--auto` / `--confirm` / `--skip-post` to `auto` / `confirm` / `skip`, then run `node "{toolkit-root}/scripts/pr-review-config.mjs" resolve --repo-path {path} [--post-mode <translated value>]` → `postMode`, which gates Step 9.2. Pass `--prior-comments ignore` for `--clean` or `--prior-comments read` for `--with-comments`; the same call returns `priorComments`, which gates Step 2. Surface the returned `notice` whenever it is present: on `firstRun: true` it is the one-time introduction, otherwise it reports a config value that was ignored. IF the user asks how these settings work, or about a value the `notice` reports as ignored -> read [config/pr-review-local.md](./config/pr-review-local.md) (keys, precedence, first-run folder).

## my prs

1. Read `.github/prompts/workflows/registry/index.md` to get all repos.
2. For each repo: read its registry entry, load [providers/{pr-platform}.md](./providers/) and run its `listMyPrs` recipe for that repository.
3. Display the combined list with repo name, ID, title, created date and whether it is a draft, then let the user pick one to review and continue Step 0 from step 1 with that PR's id.

## Workflow

Orchestration entry point is [workflow.md](./workflow.md); it indexes three step files under [steps/](./steps/) (`prep.md` Steps 0–5, `analyze.md` Steps 6–7, `finalize.md` Steps 8–9). The provider seam contract is in [providers/_index.md](./providers/_index.md).

**Do NOT read** [reference.md](./reference.md), [rules.md](./rules.md), or [decision.md](./decision.md) upfront. They are loaded on-demand:

- `reference.md` — read only when a workflow step says "See reference.md".
- `providers/{pr-platform}.md` — read in Step 0 (resolve provider); recipes invoked in Steps 1, 2, 5, 7, 9.1b, 9.2.
- `rules.md` — subagents read for review criteria (smell catalog, corner cases).
- `decision.md` — main agent reads in Step 8 for verdict + Action Items gates.
- `steps/header-template.md` — read in Step 5 for the `00-header.md` template.
- `config/pr-review-json.md` — read in Step 0 step 3 (derive mode only).
- `config/pr-review-local.md` — read only when Step 0 step 6 says so.
- `tags.md` — canonical Action-Item tag taxonomy; the tag allowlist is inlined into each producer's output-format section, so subagents need not load `tags.md` in full. Consumers (finalize / decision / reference / rules / anti-patterns) point to it for tag meaning, sort, and rendering.

## Step-by-Step Execution

```
1. Read workflow.md to get the orchestrator + step file index.
2. Before each step, read the matching step file (steps/prep.md / steps/analyze.md / steps/finalize.md) if not yet loaded.
3. Execute steps 0–9 of the Flow Summary ONE BY ONE, in order. Never skip a step.
```

The review is finished when all of Step 9 has run, including the 9.3 worktree cleanup, which runs even when posting is declined, skipped or fails. A todo list is optional: keep one when it helps or the user asks for it, but no step waits on it, and every gate applies whether or not you track it.

**Key Principle**: Check out the PR source branch into an isolated git worktree (parallel-safe; never touches the user's working tree); subagents do deep analysis in their own contexts and write directly to section files, and the main agent works from their summaries ([steps/analyze.md](./steps/analyze.md) Step 7, [workflow.md](./workflow.md) Rule 4).

## Rules

- Skill body and all files in this directory are HOST-AGNOSTIC. Any host-specific recipe (URL format, fetch / post, auto-link rules) belongs in `providers/<name>.md`, never in `workflow.md` / `reference.md` / `rules.md` / `decision.md`.
- Subagents under `{toolkit-root}/agents/pr-*.agent.md` read this skill's files via `{toolkit-root}/skills/pr-review/...` paths (where `{toolkit-root}` is the path Step 0 resolved). When moving files inside this skill, update those path refs in the agent files and in the toolkit's `.github/fragments/` sources they include.
- This skill declares no `tools`; the session's tool policy applies.

## References

- [workflow.md](./workflow.md) — main orchestrator (intro + section-file model + Rules + step file index + Anti-Summarization Rule + Flow Summary).
- [steps/prep.md](./steps/prep.md) — Steps 0–5 (provider, fetch, section scaffolding).
- [steps/header-template.md](./steps/header-template.md) — the `00-header.md` section template (Step 5).
- [steps/analyze.md](./steps/analyze.md) — Steps 6–7 (intent + parallel subagent dispatch).
- [steps/finalize.md](./steps/finalize.md) — Steps 8–9 (verdict, assemble, post) and the PR Comment Rules.
- [reference.md](./reference.md) — section file templates, decision rules, review heuristics.
- [rules.md](./rules.md) — review criteria, smell catalog (subagents).
- [decision.md](./decision.md) — verdict gates + Action Items construction gates (main agent, Step 8).
- [tags.md](./tags.md) — canonical author-facing Action-Item tag taxonomy (Severity + Kind + Confidence closed sets, ordering, axis mapping, rendering, allowlist). Subagents reach it via the inline allowlist line in their output-format section.
- [providers/_index.md](./providers/_index.md) — provider contract spec.
- [config/pr-review-json.md](./config/pr-review-json.md) — the optional committed `.github/pr-review.json` (derive mode; the `worktree` block).
- [config/pr-review-local.md](./config/pr-review-local.md) — the machine-local `.github/pr-review.local/` preferences.
- [anti-patterns/index.md](./anti-patterns/index.md) — global detection rules and group index.
