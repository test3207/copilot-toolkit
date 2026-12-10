# ADO provider (pr-platform: ado)

Recipes for reviewing PRs hosted on Azure DevOps (`dev.azure.com` / `<org>.visualstudio.com`).

## Registry fields required

The `repoContext` (from a matched registry entry, OR derived in derive mode) MUST resolve these:

| Field | Example | Notes |
| --- | --- | --- |
| `repo-guid` | `<repo-guid>` | The repository GUID (NOT the name), used in every REST URL. In **derive mode** it is not in the git remote — resolve it once from `repoName` (see *Resolving repo identity in derive mode* below). |
| `ado-repo` | `org: <org>, project: <project>` | Web URL needs the repo NAME, fetched from `getPrInfo`. In derive mode, `org`/`project` come from the derived git remote. |
| `ado-resource-guid` | `499b84ac-1321-427f-aa17-267ca6975798` | Resource ID for `az account get-access-token --resource ...`. Defaults to the well-known ADO public resource GUID; override only for sovereign clouds (registry `ado-resource-guid` or `.github/pr-review.json` `resource-guid`). |

If `ado-resource-guid` is omitted, use `499b84ac-1321-427f-aa17-267ca6975798` (public ADO).

`ado-repo-server` and `ado-access` from older registry entries or `.github/pr-review.json` files are ignored.

### Resolving repo identity in derive mode

When there is no registry entry and `.github/pr-review.json` did not supply `repo-guid`, resolve it once before `getPrInfo`:

`node "{toolkit-root}/scripts/ado-rest.mjs" get-repo --org {org} --project {project} --repo-name {repoName}` → prints `{ id, name, defaultBranch }`; take `.id` as `repoGuid`, `.name` as `repoNameForLinks`.

In registry mode this step is skipped (the entry already carries `repo-guid`).

## accessMethods

One method: `rest`. Every operation runs `scripts/ado-rest.mjs` from the terminal, which authenticates with an `az` bearer token and calls ADO REST (`https://{org}.visualstudio.com/...`). Payloads go to files, so PR bodies, threads and the posted comment never enter main-agent context.

An authenticated `az` is **required** for ADO review. Workflow Step 0 runs the preflight doctor (`scripts/preflight.mjs --platform ado`); if `az` is missing or not signed in, it reports it as `blocking` and Step 0 STOPS with remediation. **There is no offline mode.**

**Cross-org**: every call takes `{org}` from `repoContext`, so one signed-in `az` reviews PRs across any org whose tenant that identity can reach. See the Tenant pitfall under `postComment`: each org maps to one AAD tenant; if `az` is signed into the wrong tenant the REST call returns 203/401 -- re-run `az login --tenant <id>` (the preflight reports the current `deps.az.tenantId`).

## getPrInfo

`node "{toolkit-root}/scripts/ado-rest.mjs" get-pr --org {org} --project {project} --repo-guid {repo-guid} --pr-id {prId} --out pr-review/{repo}/{prId}/raw-pr.json` — saves the PR object (with work-item refs) for downstream steps; the payload never enters main-agent context. For sovereign clouds add `--resource-guid {ado-resource-guid}`.

### Mapping to standard `prInfo`

| Standard field | ADO source |
| --- | --- |
| `prId` | `pullRequestId` |
| `title` | `title` |
| `description` | `description` |
| `author` | `createdBy.displayName` |
| `sourceBranch` | `sourceRefName` → strip `refs/heads/` |
| `targetBranch` | `targetRefName` → strip `refs/heads/` |
| `state` | `status` mapped: `active`→`active`, `abandoned`→`abandoned`, `completed`→`merged` (REST returns the names; older servers may return `1`/`2`/`3` in the same order). Treat any non-`active` value as final. |
| `created` | `creationDate` |
| `reviewers` | `reviewers[*]` → `{ name: displayName, vote: vote }`. Vote values: `10`=approved, `5`=approved-with-suggestions, `0`=no-vote, `-5`=waiting, `-10`=rejected. |
| `headSha` | `lastMergeSourceCommit.commitId` (the head of the source branch as ADO sees it). Not used by ADO `fileLinkTemplate`; `repoFileLinkTemplate` needs it. |
| `additions` / `deletions` / `changedFiles` | NOT returned in the PR payload — take them from Step 3's `worktreeInfo` (`additions` / `deletions` / `changedFiles`), which `scripts/pr-review-worktree.mjs setup` computes from the fetched refs. Since getPrInfo (Step 1) runs before the worktree (Step 3), leave these `0` at Step 1 and fill them in from `worktreeInfo` before the Step 5 header. |
| `workItemRefs` | `workItemRefs[*].id` (only when `includeWorkItemRefs=true`) |
| `repoNameForLinks` | `repository.name` — the short name, NOT the GUID. The ADO web UI URL requires the name. |
| `prRef` | `!{pullRequestId}`, ADO's PR mention. |

### Status check pitfall

Do NOT use `lastMergeCommit` to determine merge status — it is ADO's merge-preview blob and exists even for Active PRs. Always use `status`.

## getThreads

`node "{toolkit-root}/scripts/ado-rest.mjs" get-threads --org {org} --project {project} --repo-guid {repo-guid} --pr-id {prId} --out pr-review/{repo}/{prId}/raw-threads.json --digest pr-review/{repo}/{prId}/threads-digest.md` — saves the thread array (already unwrapped from `.value`) and the Markdown digest Step 2 reads: one entry per thread with its file, line and status, and its comments without the `system` ones, each with its author's name and id (the id is what `bot-identity-ids` lists).

### Filtering

- Ignore system messages — the first comment's `commentType` is `system`, or the author display name typically ends with `Services.TFS` or matches a registry-listed bot identity. Consult the registry's `bot-identity-ids` if present.
- File-anchored threads have `threadContext.filePath` populated.
- Thread `status` names: `active`, `fixed`, `closed`, `byDesign`, `wontFix`, `pending`; absent on system threads (older servers return `1`=Active, `2`=Fixed, `4`=Closed).

## listMyPrs

Used by `my prs`. `node "{toolkit-root}/scripts/ado-rest.mjs" list-prs --org {org} --project {project} --repo-guid {repo-guid}` prints the signed-in user's active PRs in that repository as `[{ id, title, created, isDraft, sourceBranch, targetBranch }]`.

## fileLinkTemplate

```text
https://{org}.visualstudio.com/{project}/_git/{repoNameForLinks}/pullrequest/{prId}?path=/{path}&line={startLine}&lineEnd={endLine}&lineStartColumn=1&lineEndColumn=1&type=2&lineStyle=plain&_a=files
```

Substitution rules:

- `{org}`, `{project}` — from registry; `{repoNameForLinks}`, `{prId}` — from `prInfo`. The workflow Step 5 substitutes these BEFORE passing the template to subagents.
- `{path}` — repo-relative, no leading `/`: the template already writes `path=/{path}`, the leading `/` ADO needs. URL-encode spaces (`%20`) and `#`; slashes stay literal.
- `{startLine}` — 1-based.
- `{endLine}` — 1-based. For a single-line ref, set `{endLine}` equal to `{startLine}`.
- `type=2` — right (new) side of the diff. `lineStyle=plain` — avoid sticky column highlighting.

Concrete example (placeholders only):

```text
https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<prId>?path=/src/Foo.cs&line=42&lineEnd=88&lineStartColumn=1&lineEndColumn=1&type=2&lineStyle=plain&_a=files
```

The post-substitution template that subagents receive looks like (with `{org}` `{project}` `{repoNameForLinks}` `{prId}` already resolved):

```text
https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<prId>?path=/{path}&line={startLine}&lineEnd={endLine}&lineStartColumn=1&lineEndColumn=1&type=2&lineStyle=plain&_a=files
```

### repoFileLinkTemplate

The PR link above opens a file in the PR's Files view, which lists only the files the PR changes, so it cannot show a caller, a peer or a document the PR does not touch. For those, link the repository's file view at the PR head commit:

```text
https://{org}.visualstudio.com/{project}/_git/{repoNameForLinks}?path=/{path}&version=GC{headSha}&line={startLine}&lineEnd={endLine}&lineStartColumn=1&lineEndColumn=1&lineStyle=plain&_a=contents
```

`version=GC{headSha}` selects the commit (`GC` = commit; `GB` would select a branch, which moves). Step 5 substitutes `{org}`, `{project}`, `{repoNameForLinks}` and `{headSha}`; the `{path}`, `{startLine}` and `{endLine}` rules are the ones above.

## autoLinkForbiddenPatterns

ADO renders bare `#<digits>` as work-item auto-links — they resolve to random / non-existent work items in posted PR comments.

| Pattern (regex) | Auto-links to | Safe replacement |
| --- | --- | --- |
| `(?<!\w)#\d+` | Work item with that ID | `[N]` for cross-finding refs; `Finding 5` (no `#`) for prose; `AB#<id>` for intentional org-qualified WI link; `ICM <id>` (no `#`) for incident IDs; `!<prId>` for PR refs |

Patterns that the `(?<!\w)#\d+` regex does NOT match (intentionally — these are safe):

- Markdown headings: `# Title`, `## Section` — there is a space after `#`.
- `AB#<id>` -- `#` follows a word character.
- File line anchors inside link display text: `[Foo.ts#L42](url)` — letter `L` prefix before digits.
- URL parameters: `&line=42&lineEnd=117` — no `#` preceding the digits.

## postComment

`node "{toolkit-root}/scripts/ado-rest.mjs" post-comment --org {org} --project {project} --repo-guid {repo-guid} --pr-id {prId} --body-file pr-review/{repo}/{prId}/pr-comment.md` — always creates a NEW thread (never a reply) and prints `{ threadId, status, commentId }`. The body never enters main-agent context. For sovereign clouds add `--resource-guid {ado-resource-guid}`.

### Tenant pitfall

ADO REST calls require the Azure AD tenant that the target org's subscription lives in. Before the REST call:

<!-- lint-recipes: allow single-command az tenant guard kept inline by design (issue #5 scope note) -->
```pwsh
$expectedTenant = '<tenant-guid-for-this-org>'   # carry on the registry entry as `ado-tenant-id`
$currentTenant = (az account show --query tenantId -o tsv)
if ($currentTenant -ne $expectedTenant) {
    Write-Error "Wrong tenant ($currentTenant). Run: az account set --subscription <sub-in-target-tenant>"
}
```

Each ADO org maps to exactly one tenant; the registry's `ado-tenant-id` field (`tenant` in `.github/pr-review.json`) carries the expected GUID per org.

## commentCapabilities

Feeds the `pr-review-assemble.mjs comment` meta (Step 8, item 5). ADO PR comments render `<details><summary>` collapsible blocks, but ONLY with a blank line after `</summary>` AND after `</details>` (the assembler always emits this format).

| Meta field | Value | Why |
| --- | --- | --- |
| `wrap` | `true` | Outer whole-comment `<details open>` keeps multi-round review threads compact (one collapsible block per round). **Caveat**: Azure DevOps Services honors the `open` attribute (default-expanded); some older self-hosted ADO Server versions strip it, so the outer block renders default-COLLAPSED there — still fully functional, just initially closed. If your ADO Server does this and you want default-expanded, set `wrap: false`. |
| `collapse` | omit (collapse every present curated section) | `<details>` renders in ADO PR comments. On an ADO Server that does not render `<details>` at all, set `collapse: []` to emit a flat comment. |
| `data` | `top` | The PR page renders an HTML comment as nothing, and the threads API returns the comment exactly as posted, so the hidden `review.json` block costs the reader nothing and an agent reads it first. A notification email has been reported to show it as text: where that matters, set `bottom` (after the review) or `none` (`review.json` stays local only). |
| `maxLength` | `150000` | ADO refuses a longer thread comment ("A discussion comment cannot be longer than 150000 characters"). The limit counts characters, not bytes: a comment of 150,000 CJK characters was accepted and one of 150,001 ASCII characters refused. |
