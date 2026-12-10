# GitHub provider (pr-platform: github)

Recipes for reviewing PRs hosted on GitHub (`github.com` / GHES). Prefers `gh` CLI for simplicity; falls back to REST + token when `gh` is unavailable.

## Registry fields required

The `repoContext` (from a matched registry entry, OR derived in derive mode) MUST resolve these:

| Field | Example | Notes |
| --- | --- | --- |
| `github-owner` | `octocat` | The repo owner (user or org). In **derive mode** this is the `owner` parsed from the git remote. |
| `github-repo` | `hello-world` | The repo short name. In derive mode this is the derived `repoName`. |
| `github-host` | `github.com` | Optional. Defaults to `github.com`; override for GHES (registry `github-host` or `.github/pr-review.json`). |

`gh` CLI MUST be authenticated for the host (`gh auth status` must show `Logged in`). If not, instruct the user to run `gh auth login` — do not attempt interactive auth from the agent.

## accessMethods

`gh-access` (a `repoContext` field; default `auto`) selects how this provider talks to GitHub. Workflow Step 0 resolves it after running the preflight doctor (`scripts/preflight.mjs --platform github`).

GitHub review **requires** either an authenticated `gh` CLI or a `GITHUB_TOKEN`. If neither is present, preflight reports it as `blocking` and Step 0 STOPS with remediation. **There is no offline mode.**

| Method | Selected when | Transport |
| --- | --- | --- |
| `cli` | `gh` is installed and authenticated (preflight `deps.gh.authed`) | `gh` CLI |
| `rest` | no `gh`, but `GITHUB_TOKEN` is set | REST + bearer token |

`auto` resolution order: `cli` -> `rest`. An explicit `.github/pr-review.json` `gh-access` value overrides.

Each op below documents a `gh` recipe and a REST recipe. `cli` runs `gh`; `rest` runs the REST recipe.

## getPrInfo

`node "{toolkit-root}/scripts/github-rest.mjs" get-pr --owner {github-owner} --repo {github-repo} --pr-id {prId} --out pr-review/{repo}/{prId}/raw-pr.json` (add `--host {github-host}` for GHES) — prefers the authenticated `gh` CLI, falls back to REST + `GITHUB_TOKEN` automatically. Saves the PR object with the fields the mapping below needs. Each entry in `reviews` keeps only `author.login` and `state`: review bodies are prior PR comments, which Step 2 fetches through getThreads (and clean mode skips).

### Mapping to standard `prInfo`

| Standard field | GitHub source (gh JSON) |
| --- | --- |
| `prId` | `number` |
| `title` | `title` |
| `description` | `body` |
| `author` | `author.login` |
| `sourceBranch` | `headRefName` |
| `targetBranch` | `baseRefName` |
| `state` | `state` mapped: `OPEN`→`active`, `MERGED`→`merged`, `CLOSED`→`closed`. If `isDraft` is true AND state is OPEN → treat as `active` but flag in TL;DR. |
| `created` | `createdAt` |
| `reviewers` | Union of `reviewRequests[*].login` (pending) and `reviews[*]` reduced to `{ name: author.login, vote: state }`. GitHub `state` values: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`. |
| `headSha` | `headRefOid` — REQUIRED by the link templates below. |
| `additions` / `deletions` / `changedFiles` | direct fields. |
| `workItemRefs` | `closingIssuesReferences[*]` (issues linked via "Fixes #N" in description) — surface as `{owner}/{repo}#{number}` strings. |
| `repoNameForLinks` | `{owner}/{repo}` (used inside the link templates). |
| `prRef` | `{owner}/{repo}#{number}`: the qualified form, which the `#N` auto-link gate allows. |

## getThreads

GitHub PRs have three comment surfaces — the script fetches ALL of them into one file:

`node "{toolkit-root}/scripts/github-rest.mjs" get-threads --owner {github-owner} --repo {github-repo} --pr-id {prId} --out pr-review/{repo}/{prId}/raw-threads.json --digest pr-review/{repo}/{prId}/threads-digest.md` (add `--host {github-host}` for GHES) → `{ issueComments: [...], reviewComments: [...], reviews: [...] }`, and the Markdown digest Step 2 reads: reviews, file-comment threads (replies under their first comment) and conversation comments, each with its author. `issueComments` = general PR conversation ("Add a comment"); `reviewComments` = file-anchored ("Review changes"); `reviews` = each submitted review with its summary `body` and `state` (an empty body is a bare approval or a container for file-anchored comments). getPrInfo's `get-pr` keeps only each review's author and state, so this is the only place review summaries are read, and clean mode skips it.

### Filtering

- Every entry carries its author as `user.login` and `user.type`. A bot account has `user.type` `Bot`, whether or not its login ends with `[bot]`.
- Keep all review feedback: every `reviews` and `reviewComments` entry, whoever wrote it. An automated reviewer is a reviewer: GitHub's Copilot review writes its summary as `copilot-pull-request-reviewer[bot]` and its file comments as `Copilot`, both `Bot`, and both count as earlier feedback the review should not repeat.
- In `issueComments`, ignore a bot account's status reports (`user.type` `Bot`: CI results, coverage, deploy previews, dependency notices from `github-actions[bot]`, `dependabot[bot]` and the like). Keep a bot's conversation comment that is review feedback, such as another AI reviewer's comment, or this tool's own `## AI Code Review` comment posted through the issue-comment fallback under a bot token.
- File-anchored comments expose `path`, `line`, and `original_line` fields.
- Review states: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. A `DISMISSED` review is invalidated by a subsequent push.

## listMyPrs

Used by `my prs`. `node "{toolkit-root}/scripts/github-rest.mjs" list-prs --owner {github-owner} --repo {github-repo}` (add `--host {github-host}` for GHES) prints the authenticated user's open PRs in that repository as `[{ id, title, created, isDraft, sourceBranch, targetBranch }]`. Prefers `gh`; falls back to REST + `GITHUB_TOKEN`.

## setupWorktree

GitHub keeps every PR head at `refs/pull/{prId}/head` on the base repository, including a fork PR (whose branch is not on `origin`) and a merged PR whose branch was deleted. Step 3 adds `--source-ref pull/{prId}/head` to the `pr-review-worktree.mjs setup` command, so the worktree and the diff come from that ref instead of `origin/{sourceBranch}`.

## fetchDiff

Optional override of Step 4's default (`git --no-pager diff origin/{target}...origin/{source}`). Use it **only** as a fallback when that three-dot diff is empty because the PR is already merged (its head is an ancestor of the target; after a squash merge it is not, and the diff still works) -- e.g. a Step 1 override that reviews a merged PR. `gh pr diff` returns the canonical PR patch regardless of merge state:

`node "{toolkit-root}/scripts/github-rest.mjs" get-diff --owner {github-owner} --repo {github-repo} --pr-id {prId} --out pr-review/{repo}/{prId}/diff.txt` (add `--host {github-host}` for GHES) — the canonical PR patch regardless of merge state.

## fileLinkTemplate

Use the **permalink** form (anchored to `headSha`) — it survives subsequent pushes to the source branch, unlike `/pull/{prId}/files#diff-{hash}` which uses fragile diff hashes:

```text
https://{host}/{owner}/{repo}/blob/{headSha}/{path}#L{startLine}-L{endLine}
```

Substitution rules:

- `{host}`, `{owner}`, `{repo}`, `{headSha}` — workflow Step 5 substitutes these BEFORE passing the template to subagents.
- `{path}` — repo-relative, NO leading `/`. URL-encode spaces (`%20`); slashes stay literal.
- `{startLine}` — 1-based.
- `{endLine}` — 1-based. For a single-line ref, OMIT `-L{endLine}` entirely (write `#L{startLine}` only). The template recipient is responsible for this omission — do NOT emit `#L42-L42`, write `#L42`.

Concrete example (`octocat/hello-world` at SHA `abc123`):

```text
https://github.com/octocat/hello-world/blob/abc123def456/src/foo.ts#L42-L88
```

Single-line example:

```text
https://github.com/octocat/hello-world/blob/abc123def456/src/foo.ts#L42
```

The post-substitution template that subagents receive looks like:

```text
https://github.com/octocat/hello-world/blob/abc123def456/{path}#L{startLine}-L{endLine}
```

(Subagent applies the single-line omission rule itself.)

### repoFileLinkTemplate

The same string as `fileLinkTemplate`: a `blob/{headSha}` permalink opens any file at the PR head, whether the PR changes it or not.

### Why permalink, not diff view

`/pull/{prId}/files#diff-{base64-hash}R{N}` works but the `diff-{hash}` part is computed from the file path and breaks when the file moves; `blob/{sha}/{path}#L{N}` is permanent and human-readable.

## autoLinkForbiddenPatterns

GitHub auto-links several bare patterns in posted comments. Subagents must avoid them.

| Pattern (regex) | Auto-links to | Safe replacement |
| --- | --- | --- |
| `(?<!\w)#\d+` | Issue or PR with that number in the same repo | `[N]` for cross-finding refs; `Finding 5` (no `#`) for prose; `{owner}/{repo}#N` for intentional cross-repo issue refs (already an absolute auto-link target — fine); `PR 1234` or `issue 1234` (no `#`) for plain text mentions |
| `@[A-Za-z0-9-]+` | User or team mention (sends a notification) | `@<user>` only when an actual at-mention is intended; otherwise write the name without `@`, or escape as `\@user` |
| `\b[0-9a-f]{7,40}\b` (bare hex) | Commit in the same repo | Wrap in a Markdown link `[abc1234](https://github.com/.../commit/abc1234567)` or quote as inline code `` `abc1234` `` |
| `GH-\d+` | Issue/PR (alt syntax for `#N`) | The replacements for `#N`; a plain text mention is `PR 1234` or `issue 1234`. |

Patterns NOT matched by `(?<!\w)#\d+` (safe):

- Markdown headings: `# Title`, `## Section`.
- A qualified reference `{owner}/{repo}#N` -- `#` follows a word character.
- File line anchors in link display text: `[Foo.ts#L42](url)` — letter prefix.
- URL parameters: `?line=42` — no `#`.

Patterns NOT matched by `@<word>` (safe):

- Email addresses inside link targets: `mailto:foo@bar.com`.
- Code blocks (GitHub does not auto-link inside `` ``` ``).

## postComment

`node "{toolkit-root}/scripts/github-rest.mjs" post-review-comment --owner {github-owner} --repo {github-repo} --pr-id {prId} --body-file pr-review/{repo}/{prId}/pr-comment.md --pr-file pr-review/{repo}/{prId}/raw-pr.json --diff-file pr-review/{repo}/{prId}/diff.txt` (add `--host {github-host}` for GHES) — posts the curated comment as a **file-anchored review comment** (`subject_type=file`) and prints `{ url, resolvable }`. Prefers `gh`; falls back to REST + `GITHUB_TOKEN`.

### Why a file-anchored review comment (resolvable)

A holistic review must land as ONE complete comment AND be **resolvable**, so the author can mark it done across review rounds. GitHub only makes **review comments** (Files-changed tab, anchored to a file/line) resolvable — a plain issue comment (Conversation tab, `POST /issues/{number}/comments`) has no "Resolve conversation" affordance at all.

So `post-review-comment` uses `POST /repos/{owner}/{repo}/pulls/{number}/comments` with `subject_type=file`, `commit_id={headRefOid}`, `path={first changed file}` — one resolvable thread anchored to the first changed file, carrying the whole curated body. The script derives `commit_id` from `--pr-file` (`headRefOid`) and `path` from the first `+++ b/…` entry in `--diff-file`; pass `--commit-id` / `--path` to override.

We deliberately do NOT explode the review into GitHub's per-line comment model (one thread per finding) — the curated single comment is the product; per-finding threads are exactly the review spam this tool avoids.

**Fallback**: if the anchor cannot be resolved (no head commit / no changed file) or GitHub rejects the review-comment POST (e.g. the commit is not part of the PR), the script automatically falls back to a plain issue comment and reports `resolvable: false, fellBackToIssueComment: true` — posting never silently fails.

### Auth pitfall

`gh` CLI handles auth via keyring. For REST fallback, `$env:GITHUB_TOKEN` is the standard env var; `gh auth token` prints the current keyring token if you need to inject it. Never paste a token into the agent context; export it in the shell.

## commentCapabilities

Feeds the `pr-review-assemble.mjs comment` meta (Step 8, item 5). GitHub renders GitHub-Flavored Markdown plus a safe HTML subset including `<details><summary>`, so the collapsible comment works natively.

| Meta field | Value | Why |
| --- | --- | --- |
| `wrap` | `true` | `<details open>` (default-expanded; click to collapse) is honored — each review round posts as one collapsible block. |
| `collapse` | omit (collapse every present curated section) | `<details>` renders for every section. |
| `data` | `top` | GitHub renders an HTML comment as nothing, and the REST and GraphQL `body` return it as written, so the hidden `review.json` block costs the reader nothing and an agent reads it first. |
| `maxLength` | `65536` | GitHub refuses a longer comment body with HTTP 422 ("Body is too long (maximum is 65536 characters)"), the issue-comment fallback included. |
