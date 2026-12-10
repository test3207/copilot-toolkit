# Step 0–5: Setup, Fetch, Section Scaffolding

Sourced from [workflow.md](../workflow.md). Main agent runs these sequentially.

## Step 0: Resolve provider

Read `repoContext.pr-platform` (from the matched registry entry in registry mode, or the derived value in derive mode). If missing, default to `ado` (back-compat). Read `providers/{pr-platform}.md` -- this provider file defines `getPrInfo`, `getThreads`, `fileLinkTemplate`, `autoLinkForbiddenPatterns`, and `postComment` recipes used by Steps 1, 2, 5, 7, 9.1b, and 9.2 below.

If `providers/{pr-platform}.md` does not exist, STOP and ask the user to author it per `providers/_index.md`.

**Derive mode only**: if `repoContext` came from git-remote derivation and the provider needs an identity the remote did not supply (e.g. ADO `repo-guid`), run the provider's identity-resolution recipe now (ADO: *Resolving repo identity in derive mode* in `providers/ado.md`). In registry mode the entry already carries these, so skip.

**Preflight, access method, post-mode and prior-comments**: SKILL.md Step 0 resolved these (its steps 5 and 6); reuse its results. Steps 1, 2, and 9 run the recipe variant for the resolved access method (`providers/{pr-platform}.md` -> `accessMethods`), Step 2 follows `priorComments`, and Step 9.2 follows `postMode`.

## Step 1: Get PR Info

Run the **getPrInfo** recipe from `providers/{pr-platform}.md`. Extract the standard `prInfo` object (fields documented in `providers/_index.md`). Skip the review if `state` is not `active` -- unless the user explicitly asked to review this PR in its current state (a *Step 1 override*); then continue and say the state in the TL;DR. A merged PR is reviewed as it merged (its head), by the rules of the toolkit that runs, even where the PR changed those rules; a finding the target branch has fixed since the merge is not an Action Item (Step 8).

## Step 2: Get Existing PR Comments

**Clean mode** (`priorComments` is `ignore`, from `--clean` or `config.json`): skip this step. Do not run getThreads and do not read the PR's comments by any other route; the review rests on the PR description and the diff alone, and does not try to avoid repeating earlier feedback. Step 8 puts the clean-mode line in the TL;DR (see [reference.md](../reference.md#tldr-section-file-template)), so the reader knows.

Otherwise run the **getThreads** recipe from `providers/{pr-platform}.md`, and read the digest it writes, `pr-review/{repo}/{prId}/threads-digest.md`: each comment with its author, grouped by thread, without HTML and link targets (code kept), an earlier AI Code Review cut to its verdict, TL;DR paragraph and Action Items. Open `raw-threads.json` only for an entry the digest cuts short. Filter out bot/system messages per the provider's filtering guidance. Note existing feedback and open issues to avoid duplicate comments; Step 7 names the feedback the author already fixed or answered in its `Run context` line.

## Step 3: Create Isolated Worktree (parallel-safe)

Instead of checking the PR branch out in the shared working tree (which fights concurrent reviews and disturbs the user's own checkout), create a dedicated git worktree per review. Two reviews of different PRs run in parallel because each gets its own detached HEAD; the user's working tree is never touched.

`scripts/pr-review-worktree.mjs` does all the deterministic git glue in one Node run (the "recipe glue = Node script" rule -- no inline multi-step shell): probe worktree availability, scaffold the self-ignored output tree, sweep leftover worktrees, allocate a new leaf `pr-review-worktree/{repo}/{prId}/<UTC yyyyMMddHHmmss>-<4 hex>` (never reused), fetch source + target, add the detached worktree, run optional enrichment, then compute the diff + submodule-bump summary. The sweep deletes every leaf of this PR and, under ALL repos' review dirs, every other leaf whose name is more than 24 hours old (a legacy `worktree` / `worktree-N` leaf has no time and is deleted on sight). Every git call runs against `{repoContext.path}` via `git -C`, so it works whether the reviewed repo is the workspace root (`path: "."`, plugin mode) or a git submodule (`path: "repos/<name>"`, L2 mode).

**Enrichment config (optional)**: the script reads the reviewed repo's own `.github/pr-review.json` `worktree` block (L3, from the base checkout) automatically. If instead the registry entry carries a `worktree` block (L2), write it to a JSON file with a file-writing tool, not the shell (e.g. `pr-review/{repo}/{prId}/worktree-config.json`) and pass `--config <that path>` -- L3 still overrides L2 if both exist. If the registry has no `worktree` block, omit `--config`. See `providers/_index.md` → *Worktree enrichment config precedence*.

```sh
node "{toolkit-root}/scripts/pr-review-worktree.mjs" setup \
  --repo-path {repoContext.path} --repo {repo} --pr-id {prId} \
  --source {sourceBranch} --target {targetBranch}
```

If `providers/{pr-platform}.md` has a `## setupWorktree` section, add the arguments it names (GitHub: `--source-ref pull/{prId}/head`, which also covers a fork PR and a merged PR whose branch was deleted).

The script prints ONE JSON object to stdout -- capture it as `worktreeInfo`. Every path in it uses `/` separators, also on Windows:

| Field | Use |
| ----- | --- |
| `worktree` | Absolute path of the searchable worktree (NOT ignored), e.g. `C:/work/app/pr-review-worktree/{repo}/{prId}/20261203081500-3fa2`. The leaf name is unique per run. Forward this value verbatim to subagents -- do NOT reconstruct from `{repo}/{prId}`. |
| `searchGlob` | Workspace-relative POSIX glob for the allocated leaf, e.g. `pr-review-worktree/{repo}/{prId}/20261203081500-3fa2/**`. Scope searches with it when the search tool takes only a workspace-relative glob; a tool that takes a path gets `worktree` instead. Forward verbatim -- do NOT reconstruct. Reads by absolute path use `worktree`, not this field; the two must not be swapped. This scope is what keeps a search off other reviews' worktrees, so a dropped glob mixes another PR's code into the findings. |
| `outDir` | Absolute path of `pr-review/{repo}/{prId}` (self-ignored) -- holds `diff.txt`, `changed-files.txt`, sections. |
| `diffFile` | Absolute path of `pr-review/{repo}/{prId}/diff.txt`, the full patch for Step 7 subagents. |
| `changedFiles` / `additions` / `deletions` | Change-size signal for Step 4. |
| `submoduleBumps` | `[{ path, from, to, commits? }]` gitlink pointer bumps (empty for most PRs; `commits` present only when submodule enrichment resolved the range). |
| `enrichment` | `{ submodules, configSource, submoduleUpdate, setup, hint? }` -- what the opt-in enrichment did. If `hint` is present (plugin mode, nothing configured), surface it ONCE, non-blocking. |
| `warnings` | Non-fatal notes -- surface to the user. One entry per leftover the sweep could not delete (with its path, the filesystem error, and whether a leaf `.gitignore` now hides it), plus the stale-target-fetch (B-031) and degraded-enrichment cases. |

Exit codes: `0` = ok; `1` = bad arguments; `2` = git setup failure (worktree unavailable / source fetch / add) -- on non-zero STOP and surface the JSON `error` field.

> The worktree lives at a NON-ignored, in-workspace path so workspace search tools reach it directly (search cannot see system-temp or ignored files). Review OUTPUT artifacts stay under the self-ignored `pr-review/` tree. The worktree is removed in Step 9.3.
> Leftovers: deletion is best effort and nothing here guarantees that no leftover remains. A leaf that cannot be deleted (an editor or indexer still holds a file in it) gets a `.gitignore` of `*`, which hides it from git status and workspace search; a later setup deletes it once the handles are released. A live tree is never hidden.
> Concurrency: reviews of DIFFERENT PRs (in any repo) run in parallel -- each has its own leaf, and the sweep leaves another PR's leaf alone for 24 hours. Same-PR SEQUENTIAL re-review is supported: the new setup deletes the aborted run's leaf. Same-PR PARALLEL review is not coordinated: a second setup for the same PR deletes the first one's live tree.

## Step 4: Get Changed Files

Step 3's script already computed and persisted the change set -- no extra `git` needed. Read from `worktreeInfo`:

- Changed-file list: `pr-review/{repo}/{prId}/changed-files.txt` (count = `worktreeInfo.changedFiles`).
- Full patch for Step 7 subagents: `pr-review/{repo}/{prId}/diff.txt` (`worktreeInfo.diffFile` is its absolute path) -- the Step 7 dispatches name it by this workspace-relative path.
- Size: `worktreeInfo.additions` / `worktreeInfo.deletions`.
- Submodule pointer bumps: `worktreeInfo.submoduleBumps`. If non-empty, note each `{path}: {from}..{to}` in the review. When submodule enrichment is enabled, a bump also carries `commits` (the resolved `from..to` log) -- summarize those instead of the bare pointer, since a lone gitlink bump hides the submodule's real change. Deep diff is opt-in (see `providers/_index.md`).

> **Empty diff on an already-merged PR**: the `target...source` range yields an empty patch when the PR head is already an ancestor of the target (the PR was merged with a merge commit or a fast-forward; a squash merge leaves the head off the target, so its diff is not empty). Normal reviews never hit this -- Step 1 skips non-`active` PRs -- but when you deliberately review a merged PR (a Step 1 override), fall back to the provider's `fetchDiff` recipe (GitHub: `gh pr diff {prId}`; see `providers/{pr-platform}.md`) so Step 7 analyzes the real change set, not an empty file. That recipe replaces only `diff.txt`, so the rest of the change set is still empty: rewrite `changed-files.txt` with a file-writing tool from the patch's `diff --git a/<old> b/<new>` headers (one `<new>` path per line), and take the change size and any submodule bump (a hunk of `Subproject commit` lines) from the patch instead of `worktreeInfo`.

**Context budget signal**: If `worktreeInfo.changedFiles` > 30 OR diff lines > 800, set `contextPressure = high`. Step 8 uses it for the Coverage Note; it does not change Step 7.

## Step 5: Create section dir + header + metadata + build the link templates

```sh
node "{toolkit-root}/scripts/pr-review-assemble.mjs" init --repo {repo} --pr-id {prId}
```

This creates `pr-review/{repo}/{prId}/sections/` and clears any prior `*.md` so a subagent's new section file doesn't collide with a prior run's. It also deletes the files an earlier run wrote after `init`, among them `link-patterns.json` and `pr-comment.md` (its `removed` output lists them), so a run that stops before Step 8 cannot lint or post the old comment. This run's files from Steps 1-4 stay.

From the provider file's `fileLinkTemplate` definition, substitute every host/registry/`prInfo`-derived placeholder (e.g. `{org}`, `{repo}`, `{prId}`, `{headSha}`) using the values from Step 1 + the matched registry entry. The result is `fileLinkTemplate` -- a string containing ONLY the per-finding placeholders `{path}`, `{startLine}`, `{endLine}`. Build `repoFileLinkTemplate` the same way from the provider's `### repoFileLinkTemplate` (the link for a file the PR does not change). Remember both strings for Step 7 dispatch and Step 8 Action Items.

Then build `forbiddenAutoLinkPatterns` from the provider's `autoLinkForbiddenPatterns` table with the script, never by copying the table:

```sh
node "{toolkit-root}/scripts/pr-review-assemble.mjs" patterns --repo {repo} --pr-id {prId} --provider "{toolkit-root}/skills/pr-review/providers/{pr-platform}.md"
```

It writes `pr-review/{repo}/{prId}/link-patterns.json`, the file every Step 7 dispatch names and the Step 9.1b gate reads. Exit 1 means the provider's table is missing or does not parse: STOP and report the script's error.

Concrete example: see `providers/{pr-platform}.md` for substituted-template examples.

Write `pr-review/{repo}/{prId}/sections/00-header.md`:

```markdown
# PR Review: {prRef} - {title}

| Field | Value |
| ----- | ----- |
| Title | {title} |
| Author | {author} |
| Source | `{sourceBranch}` |
| Target | `{targetBranch}` |
| Status | {status} |
| Created | {created} |
| Work Item | {wi link or "(none)"} |
| Reviewers | {list} |
| Repo | {repoNameForLinks}{optional " (`{repoGuid}`)"} |

> Drop the GUID suffix if the registry/provider does not surface one (e.g. GitHub).

## Metadata Analysis

### PR Size
- {n files} / {ins} insertions / {del} deletions
- {note on logic-only vs vendored-asset distinction if relevant}

### Template Checks (if registry has `pr-template`)
| Check | Result |
| ----- | ------ |
| Type checkbox | {ok / missing} |
| Description filled | {ok / placeholder} |
| Title clarity | {ok} |
| Single Responsibility | {ok / mixed} |
| Work item link | {ok / missing} |
| Locally tested | {ok / not stated} |
| UT covered | {ok / N/A} |
| Recording (only if the template asks for one) | {provided / N/A / missing} |
| Feature control | {ok / bypass with reason / missing} |
```

IF registry has NO `pr-template`: skip template-specific rows. Only flag clearly empty descriptions.
