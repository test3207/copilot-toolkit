---
name: pr-review
description: Review a pull request for code quality, corner cases, regression risk, and host-specific anti-patterns. Dispatches three parallel review subagents (logic, impact, quality), validates Medium+ findings, assembles a sectioned review.md + a curated PR comment, and posts the comment via the matched provider (ADO / GitHub). Use when asked to review a PR, check a PR for issues, or analyze a pull request before merge.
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
- `repoContext` — identical shape in both modes: `path`, `targetBranch`, `pr-platform`, `repo-guid` (if ADO), coding-standards list (registry list, or language-autodetected in derive mode), anti-pattern allowlist.
- `post-mode` — `confirm` (default) | `auto` | `skip`, via `scripts/pr-review-config.mjs`. Gates Step 9.2: `confirm` asks before posting, `auto` posts unattended, `skip` never posts. See [Machine-local `.github/pr-review.local/`](#machine-local-githubpr-reviewlocal).
- `prior-comments` — `read` (default) | `ignore`, via the same script. Gates Step 2: `read` fetches the PR's existing comments so the review does not repeat them; `ignore` (clean mode, `--clean`) neither fetches nor reads them, so the review rests on the PR description and the diff alone. Use it on a heavily iterated PR whose comment history would crowd the context. `--with-comments` reads them for one run when `config.json` says `ignore`.

## Quick Reference

| Item | Value |
| ---- | ----- |
| Tool name | `pr-review` |
| Tool version | `v3.10.1` |
| Working dir | `pr-review/{repo}/{prId}/sections/*.md` per-section files; `pr-review/{repo}/{prId}/review.md` is the terminal-concat artifact; the persisted diff is `pr-review/{repo}/{prId}/diff.txt`. All OUTPUT lives under `pr-review/`, which the skill self-ignores via a generated `pr-review/.gitignore` (`*`) on first run -- portable, needs no consumer root `.gitignore` or sync. The PR source branch is checked out into an isolated, SEARCHABLE worktree at a new leaf `pr-review-worktree/{repo}/{prId}/<UTC yyyyMMddHHmmss>-<4 hex>/` per run (Step 3, via `scripts/pr-review-worktree.mjs`) -- a SEPARATE, NON-ignored tree so workspace search tools reach it directly. Deleting it is best effort: a leftover that cannot be deleted is hidden by a leaf `.gitignore`, and a later setup deletes it (the same PR's next review at once, any review after 24 hours). Reviews never mutate the user's working tree and reviews of different PRs run in parallel. Every git call runs against `{repoContext.path}` (`git -C`), so the reviewed repo may be the workspace root (plugin mode) or a submodule (L2 mode). |
| Providers | [providers/ado.md](./providers/ado.md), [providers/github.md](./providers/github.md). Add a new file under `providers/` for new hosts, plus its credential probe in `scripts/preflight.mjs`; no workflow edits required. |
| Subagents | `.github/agents/pr-logic-reviewer.agent.md` (7a) · `.github/agents/pr-impact-analyzer.agent.md` (7b) · `.github/agents/pr-quality-checker.agent.md` (7c) · `.github/agents/pr-finding-validator.agent.md` (7d). When the toolkit runs as an installed plugin, agent names carry the plugin prefix, for example `copilot-toolkit:pr-logic-reviewer`. |

## Input Resolution (Step 0)

This skill is its own entry point; run Step 0 before anything else. Two modes, one output shape (`repoContext`):

0. Resolve `toolkit-root`, the toolkit runtime directory (it contains `plugin.json`, `skills/`, `agents/`, `scripts/` and `templates/`): (1) the directory two levels above this skill's own directory, when it contains `scripts/` (an installed plugin, or a runtime read in place); else (2) `.copilot-toolkit/build` in the workspace (submodule mount); else (3) `build` (self-hosted toolkit checkout). If none contains `plugin.json`, STOP: the runtime is not built; tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root). Consumer-owned paths stay relative to the caller cwd. If the input is `my prs`, run [my prs](#my-prs) now instead of steps 1-6.
1. Parse the input ID / URL via `node "{toolkit-root}/scripts/parse-input.mjs" "<input>"`.
2. **Registry-first**: read `.github/prompts/workflows/registry/index.md` and try to match the repo. If matched, read `.github/prompts/workflows/registry/<matched-repo>.md` for full metadata → `repoContext` (registry mode; unchanged behavior).
3. **Derive-fallback** (only when no registry index exists, or no entry matches): build `repoContext` at runtime — `node "{toolkit-root}/scripts/derive-repo-context.mjs" "$(git --no-pager remote get-url origin)" "<input>"` for `{ platform, org/project/repoName | owner/repoName }`. Derive mode reviews only the checkout it runs in: if the output has `mismatch: true` (exit code 3), the input URL names another repository, so STOP and show its `message`. Do not clone that repository or review it from elsewhere. Otherwise set `pr-platform` = derived `platform`, `repo` = `repoName`, `path = .`; then merge any [`.github/pr-review.json`](#optional-githubpr-reviewjson) fields; auto-detect coding-standards / anti-pattern language packs from the diff (see [steps/analyze.md](./steps/analyze.md) Step 6). If `platform == unknown` and no config file supplies one, STOP.
4. Read `repoContext.pr-platform` (default `ado`). Load [providers/{pr-platform}.md](./providers/) — every PR-host-specific recipe (fetch, post, URL format, auto-link rules) comes from this file. The workflow body is host-agnostic.
5. **Preflight + access method**: run `node "{toolkit-root}/scripts/preflight.mjs" --platform {pr-platform}`. ADO always uses REST; for GitHub resolve `gh-access` = `.github/pr-review.json` override else the report's `access.recommended`. A missing hard dep (node / git, or the platform credential `az`/`gh`) STOPS with remediation -- there is no offline mode. See [providers/{pr-platform}.md](./providers/) → `accessMethods`.
6. **Post-mode**: translate a command flag `--auto` / `--confirm` / `--skip-post` to `auto` / `confirm` / `skip`, then run `node "{toolkit-root}/scripts/pr-review-config.mjs" resolve --repo-path {path} [--post-mode <translated value>]` → `postMode` (`confirm` default | `auto` | `skip`), which gates Step 9.2. Precedence: CLI `--auto`/`--confirm`/`--skip-post` > machine-local `.github/pr-review.local/config.json` > `confirm`. Pass `--prior-comments ignore` for `--clean` or `--prior-comments read` for `--with-comments`; the same call returns `priorComments` (`read` default | `ignore`, precedence flag > `config.json` > `read`), which gates Step 2. Surface the returned `notice` whenever it is present: on `firstRun: true` it is the one-time introduction, otherwise it reports a config value that was ignored. See [Machine-local `.github/pr-review.local/`](#machine-local-githubpr-reviewlocal).

## my prs

1. Read `.github/prompts/workflows/registry/index.md` to get all repos.
2. For each repo: read its registry entry, load [providers/{pr-platform}.md](./providers/) and run its `listMyPrs` recipe for that repository.
3. Display the combined list with repo name, ID, title, created date and whether it is a draft, then let the user pick one to review and continue Step 0 from step 1 with that PR's id.

## Optional `.github/pr-review.json`

A consumer-owned file at the **reviewed repo's** root, used only in derive mode to supply the bits a git remote cannot reveal (and to override derived defaults). All fields optional; absent file = pure derivation + defaults. Registry mode ignores it (the registry entry wins).

```jsonc
{
  "pr-platform": "ado",            // override the derived platform if needed
  "gh-access": "auto",             // GitHub only: auto|cli|rest — override the preflight-resolved access method (ADO always uses REST)
  "repo-guid": "<guid>",            // skip the REST "get repo by name" lookup if known
  "resource-guid": "<guid>",        // sovereign-cloud resource id (not derivable)
  "tenant": "<tenant-guid>",        // sovereign-cloud tenant (not derivable)
  "target-branch": "main",          // override; normally taken from the PR object
  "coding-standards": ["common.md", "typescript.md"],  // override language autodetect
  "anti-pattern-allowlist": ["semantic.md", "control-flow.md"],  // restrict groups (naming semantic.md also loads dataflow.md)
  "pr-template": ".github/pull_request_template.md",   // enable template checks
  "worktree": {                     // OPT-IN worktree enrichment (TRUSTED repos only; default OFF)
    "submodules": false,            // false | true | "recursive" — `git submodule update --init [--recursive]` in the worktree
    "setup": ["npm ci"]             // shell commands run in the worktree so subagents get type info (compile errors, find references)
  }
}
```

Any present field augments/overrides the corresponding derived value. The schema mirrors the registry entry keys so registry mode and derive mode stay interchangeable.

**The `worktree` block is the one exception to "registry mode ignores this file".** It is L3-owned (the repo knows its own build), so its precedence is **reviewed-repo `.github/pr-review.json` > registry entry `worktree` > default OFF** — even in registry mode. Step 3's `scripts/pr-review-worktree.mjs` reads it from the **base checkout** (never the PR source branch), so a malicious PR cannot inject `setup` commands. Enable it **only for repos you trust**: `submodules` exercises the recursive-clone RCE surface (CVE-2018-11235) and `setup` runs arbitrary shell (postinstall RCE). Any enrichment failure degrades to a non-blocking warning; when nothing is configured in plugin mode the script emits a one-line hint the main agent surfaces once.

## Machine-local `.github/pr-review.local/`

Machine-local, NEVER-committed preferences for the reviewed repo. Holds `config.json` with the `post-mode` and `prior-comments` keys. The folder self-ignores via its own generated `.gitignore` (`*`) -- like the `pr-review/` output tree, it needs no edit to the repo's root `.gitignore`.

```jsonc
{
  "post-mode": "confirm",      // confirm (default) | auto | skip -- gates Step 9.2 posting
  "prior-comments": "read"     // read (default) | ignore -- gates Step 2; ignore = clean mode
}
```

- Resolved in Step 0 by `scripts/pr-review-config.mjs`; precedence **CLI flag (`--auto`/`--confirm`/`--skip-post`) > `config.json` > default `confirm`**.
- `confirm` (default) = ask before Step 9.2 posts (current behavior). `auto` = post unattended (full hands-off run). `skip` = never post; keep the local `pr-comment.md` only (dry-run).
- **`auto` is deliberately kept OUT of committed config** (registry entry / `.github/pr-review.json`): unattended posting to a real PR is an operator/machine trust decision, not a repo-shared property -- if it rode into the repo, every checkout would silently inherit it. So it lives only here (machine-local) or in a per-call `--auto` flag; the safe default is always `confirm`.
- `prior-comments`: precedence **CLI `--clean` / `--with-comments` > `config.json` > default `read`**. `ignore` skips Step 2: the PR's existing comments, including earlier AI Code Review rounds, are neither fetched nor read, and the review does not try to avoid repeating them. Unlike `auto`, it is safe to keep on: it changes what the review reads, not what it posts. A `config.json` written before this key existed reads as `read`.
- **First-run auto-init**: on an interactive run with no flag and no `config.json`, Step 0's script scaffolds this folder (defaults `confirm` and `read`), self-ignores it, and surfaces a one-time notice (the three post modes, the `auto` safety warning, and the `prior-comments` switch). Any CLI flag (`--auto` / `--confirm` / `--skip-post` / `--clean` / `--with-comments`; the unattended / CI path) writes nothing.

## Workflow

Orchestration entry point is [workflow.md](./workflow.md); it indexes three step files under [steps/](./steps/) (`prep.md` Steps 0–5, `analyze.md` Steps 6–7, `finalize.md` Steps 8–9). The provider seam contract is in [providers/_index.md](./providers/_index.md).

**Do NOT read** [reference.md](./reference.md), [rules.md](./rules.md), or [decision.md](./decision.md) upfront. They are loaded on-demand:

- `reference.md` — read only when a workflow step says "See reference.md".
- `providers/{pr-platform}.md` — read in Step 0 (resolve provider); recipes invoked in Steps 1, 2, 5, 7, 9.1b, 9.2.
- `rules.md` — subagents read for review criteria (smell catalog, corner cases).
- `decision.md` — main agent reads in Step 8 for verdict + Action Items gates.
- `tags.md` — canonical Action-Item tag taxonomy; the tag allowlist is inlined into each producer's output-format section, so subagents need not load `tags.md` in full. Consumers (finalize / decision / reference / rules / anti-patterns) point to it for tag meaning, sort, and rendering.

## Step-by-Step Execution

```
1. Read workflow.md to get the orchestrator + step file index.
2. Before each step, read the matching step file (steps/prep.md / steps/analyze.md / steps/finalize.md) if not yet loaded.
3. Execute steps 0–9 of the Flow Summary ONE BY ONE, in order. Never skip a step.
```

The review is finished when all of Step 9 has run, including the 9.3 worktree cleanup, which runs even when posting is declined, skipped or fails. A todo list is optional: keep one when it helps or the user asks for it, but no step waits on it, and every gate applies whether or not you track it.

**Key Principle**: Check out the PR source branch into an isolated git worktree (parallel-safe; never touches the user's working tree); subagents do deep analysis in their own contexts and write directly to section files. Main agent never reads source files inline; main agent never reads back full subagent payloads.

## PR Comment Rules

When posting review comments to PR:

1. **Posting is gated by `post-mode`** (resolved in Step 0 -- see [Machine-local `.github/pr-review.local/`](#machine-local-githubpr-reviewlocal)):
   - `confirm` (default): show the verdict, Action-Item count, and the local `pr-comment.md` path, ask the user to confirm, and run the provider's `postComment` recipe only on **yes**.
   - `auto`: run `postComment` immediately, no prompt (full hands-off).
   - `skip`: never post; report the local `pr-comment.md` path only.

   The provider's `postComment` recipe (Step 9.2) posts ONE resolvable comment/thread: ADO a new PR thread via `ado-rest.mjs post-comment`; GitHub a file-anchored **review comment** via `github-rest.mjs post-review-comment` (`subject_type=file`, terminal-only so the body never enters main-agent context). Worktree cleanup (Step 9.3) runs regardless of mode.
2. **Fallback** — only where the provider documents one (GitHub: an automatic fall-through to a plain — non-resolvable — issue comment when the review-comment anchor is unavailable). ADO has a single REST path; if it fails, report the error and the local `pr-comment.md` path. Always create NEW comment / thread, never reply.
3. **AI attribution header is built INTO the section template** (see [reference.md](./reference.md) → PR Comment section file template):

   ```text
   ## AI Code Review

   *Generated by GitHub Copilot (<model_name>) | <tool_name> <tool_version>*

   ---
   ```

   - `<model_name>`: state your exact model name as defined in your system instructions. Do not guess.
   - `<tool_name>`: the **Tool name** value from the Quick Reference table above. Use exactly that string.
   - `<tool_version>`: the **Tool version** value from the Quick Reference table above. Use exactly that string -- do not substitute a different version.
4. **Post the full assembled body** — the assembler emits the always-visible header + TL;DR + Action Items, then the collapsed `<details>` sections (Intent, Validation) inside an outer `<details open>`. Do NOT condense or rewrite from memory.
5. **ICM Comment is NOT posted to PR** — it is saved in `sections/90-icm.md` for manual copy-paste.

## Rules

- Skill body and all files in this directory are HOST-AGNOSTIC. Any host-specific recipe (URL format, fetch / post, auto-link rules) belongs in `providers/<name>.md`, never in `workflow.md` / `reference.md` / `rules.md` / `decision.md`.
- Subagents under `{toolkit-root}/agents/pr-*.md` read this skill's files via `{toolkit-root}/skills/pr-review/...` paths (where `{toolkit-root}` is the path Step 0 resolved). When moving files inside this skill, update the subagent path refs.
- This skill declares no `tools`; the session's tool policy applies.

## References

- [workflow.md](./workflow.md) — main orchestrator (intro + section-file model + Rules + step file index + Anti-Summarization Rule + Flow Summary).
- [steps/prep.md](./steps/prep.md) — Steps 0–5 (provider, fetch, section scaffolding).
- [steps/analyze.md](./steps/analyze.md) — Steps 6–7 (intent + MANDATORY parallel subagent dispatch).
- [steps/finalize.md](./steps/finalize.md) — Steps 8–9 (verdict, assemble, post).
- [reference.md](./reference.md) — section file templates, decision rules, review heuristics.
- [rules.md](./rules.md) — review criteria, smell catalog (subagents).
- [decision.md](./decision.md) — verdict gates + Action Items construction gates (main agent, Step 8).
- [tags.md](./tags.md) — canonical author-facing Action-Item tag taxonomy (Severity + Kind + Confidence closed sets, ordering, axis mapping, rendering, allowlist). Subagents reach it via the inline allowlist line in their output-format section.
- [providers/_index.md](./providers/_index.md) — provider contract spec.
- [anti-patterns/index.md](./anti-patterns/index.md) — global detection rules and group index.
