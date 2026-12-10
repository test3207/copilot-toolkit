# pr-review providers

Provider modules decouple `pr-review` from any single PR host. The workflow is platform-agnostic; everything host-specific lives in `providers/{name}.md`.

## How the main agent uses this

1. **Resolve provider** (workflow Step 1): read `repoContext.pr-platform` (from the matched registry entry, or derived from the git remote in derive mode). If missing, default to `ado` (back-compat). Then read `providers/{pr-platform}.md`.
2. **Treat the provider file as a contract**: it MUST expose the sections listed in the [Provider Contract](#provider-contract) below. Run the recipe under each section verbatim.
3. **Inject derived values into subagents**: the workflow Step 7 dispatch passes `fileLinkTemplate`, `repoFileLinkTemplate` (built from the provider file + Step 1 PR response) and `forbiddenAutoLinkPatterns` (the path of `link-patterns.json`, which Step 5's script reads from the provider's table) to every subagent. Subagents do NOT know which platform is in use.

**Preflight + access method**: before fetching, workflow Step 0 runs `scripts/preflight.mjs --platform {pr-platform}` to probe the real dependencies (node, git, and the platform's auth CLI). It returns a capability report + a recommended access method and, for anything missing, the exact install / sign-in command. Step 0 resolves the provider's access method (see each provider's `## accessMethods`) from the preflight result + any `.github/pr-review.json` override; a missing hard dependency (node, git, or the platform credential -- `az` for ADO, `gh` / `GITHUB_TOKEN` for GitHub) STOPS the run with remediation. There is no offline mode.

## Provider Contract

Every `providers/{name}.md` MUST contain these sections, in this order, with these exact H2 headings:

| Heading | Purpose |
| --- | --- |
| `## Registry fields required` | List of registry keys the provider expects in the matched repo entry. Workflow Step 1 validates presence. |
| `## getPrInfo` | Recipe to fetch PR metadata. MUST produce the standard `prInfo` object documented below. |
| `## getThreads` | Recipe to fetch existing PR comments/threads and write their compact digest (`threads-digest.md`, which Step 2 reads). Used by workflow Step 2 to avoid duplicate comments; not run when `prior-comments` is `ignore` (clean mode). |
| `## fileLinkTemplate` | Template string with `{path}`, `{startLine}`, `{endLine}` placeholders + concrete substitution example + handling rule for single-line refs. A `### repoFileLinkTemplate` subsection gives the template for a file the PR does not change (any file at the PR head): the same string when `fileLinkTemplate` already opens every file, as on GitHub. |
| `## autoLinkForbiddenPatterns` | Table of `pattern` (regex) + `autoLinksTo` (what the host turns it into) + `safeReplacement` (what subagents should write instead), in the [format the script reads](#standard-autolinkforbiddenpatterns-entry). Workflow Step 5 turns it into `link-patterns.json` for the Step 7 subagents and the Step 9.1b gate. |
| `## postComment` | Recipe to POST the assembled `pr-comment.md` body to the PR. Prefer terminal-only paths (CLI or REST) so the body never re-enters main-agent context. |
| `## accessMethods` | How the provider authenticates + the `auto` resolution order across its transports (CLI / REST) and the hard-stop when the required credential is missing. Workflow Step 0 resolves the method after the preflight doctor. |

Optional sections (use when applicable):

- `## listMyPrs` — recipe to list the caller's open PRs in one repository. `my prs` (SKILL.md) runs it for every registered repo on this platform; without it, `my prs` skips the platform and says so.
- `## fetchDiff` — override if the platform needs something other than `git diff origin/{target}...origin/{source}`.
- `## commentCapabilities` — how the platform renders the posted comment: the `pr-review-assemble.mjs comment` meta fields (`wrap` = outer whole-comment `<details open>`; `collapse` = which curated sections fold, omit = all, `[]` = flat; `data` = where the hidden `review.json` block goes, `top` / `bottom` / `none`; `maxLength` = the host's comment limit in characters). Workflow Step 8 (item 5) copies these into `comment-meta.json`. If a provider omits this section, the assembler defaults apply (`wrap` true, `collapse` all present, `data` top, no length limit).
- `## setupWorktree` — extra arguments Step 3 passes to `scripts/pr-review-worktree.mjs setup` so it can resolve a PR head that `git fetch origin {sourceBranch}` cannot reach: `--source-ref <ref>` names a ref on `origin` that holds the head (GitHub: `pull/{prId}/head`, which also exists for a fork PR and for a merged PR whose branch was deleted). Without the section the script fetches `origin/{sourceBranch}`, so on that platform a fork PR or a deleted branch stops Step 3 with exit 2. Step 3's script owns the entire worktree flow (availability probe, output scaffold + self-ignore, leftover sweep, unique leaf allocation, fetch source+target, detached add, optional enrichment, diff + submodule-bump summary). The searchable worktree lands at a new `pr-review-worktree/{repo}/{prId}/<UTC yyyyMMddHHmmss>-<4 hex>` leaf per run (NOT ignored; Step 3 setup returns the exact absolute path and the main agent forwards it verbatim to subagents -- do NOT reconstruct it from `{repo}/{prId}`) and outputs at `pr-review/{repo}/{prId}` (self-ignored; fixed).

**Worktree enrichment config precedence** (the `worktree` block: `{ submodules, setup }`): reviewed-repo `.github/pr-review.json` `worktree` > registry entry `worktree` (passed to the script via `--config`) > default OFF. This block is L3-owned, so it wins even in registry mode (the one documented exception to "registry mode ignores `pr-review.json`"); orchestration fields (`pr-platform`, `path`, `repo-guid`, …) still follow the normal registry-wins rule. The script reads the L3 block from the **base checkout**, never the PR source, so a PR can't inject `setup` commands. Enrichment is opt-in / trusted-repos-only and always degrades to a non-blocking warning on failure. See [config/pr-review-json.md](../config/pr-review-json.md).

### Standard `prInfo` object

`getPrInfo` MUST emit (or document how to extract) these fields:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `prId` | string | yes | The PR number (or platform-equivalent ID). |
| `title` | string | yes | |
| `description` | string | yes | Empty string OK. |
| `author` | string | yes | Display name. |
| `sourceBranch` | string | yes | Short ref (no `refs/heads/`). |
| `targetBranch` | string | yes | Short ref. |
| `state` | enum | yes | `active` \| `merged` \| `closed` \| `abandoned`. Skip review if not `active`. |
| `created` | ISO-8601 string | yes | |
| `reviewers` | list of `{name, vote}` | yes | Empty list OK. |
| `headSha` | string | yes | SHA of the source branch head (needed by some link templates). |
| `additions` | number | yes | Total `+` lines. |
| `deletions` | number | yes | Total `-` lines. |
| `changedFiles` | number | yes | File count. |
| `workItemRefs` | list of strings | no | If platform supports linked work items (ADO), surface them; else omit. |
| `repoNameForLinks` | string | yes | The short repo identifier used inside the link templates (e.g. ADO `repository.name`, GitHub `repo`). |
| `prRef` | string | yes | How the host's Markdown refers to this PR, for the Step 5 header and the Step 7 dispatch prompt (ADO `!{prId}`, GitHub `{owner}/{repo}#{prId}`). |

### Standard `fileLinkTemplate` rules

Each of the two templates (`fileLinkTemplate`, `repoFileLinkTemplate`) MUST:

1. Be a single line.
2. Contain `{path}` (repo-relative, no leading `/`; a host that needs one writes it in the template, as ADO's `path=/{path}` does).
3. Contain `{startLine}`.
4. Either contain `{endLine}` OR document how to omit it for single-line refs.
5. Resolve to an absolute URL when substituted.

The workflow Step 5 substitutes any registry/PR values (e.g. `{org}`, `{prId}`, `{headSha}`) before passing the templates to subagents — subagents only substitute `{path}`/`{startLine}`/`{endLine}`.

### Standard `autoLinkForbiddenPatterns` entry

Each row:

```
| Pattern | Auto-links to | Safe replacement |
| --- | --- | --- |
| `#\d+` | (GitHub) issue/PR with that number | `[N]` for finding refs, `Issue N` (no `#`) for issue refs |
```

Workflow Step 5 runs `pr-review-assemble.mjs patterns`, which reads the table into `pr-review/{repo}/{prId}/link-patterns.json`, a JSON array of `{ "pattern", "autoLinksTo", "safeReplacement" }`. Step 7 gives that file to every subagent, and Step 9.1b passes it to `pr-review-assemble.mjs lint`; any match makes the gate exit 3 and aborts the post. The script reads:

- The first table in the section outside fenced code and HTML comments, so a commented-out table is never read: a header row whose three cells start with `Pattern`, `Auto-links to` and `Safe replacement`, in that order, a delimiter row, then one row per pattern. Every row starts with `|`, and a blank line ends the table: GitHub reads a text line right after a table as one more row, so any other line there fails.
- The pattern: the first inline code span in the Pattern cell, a JavaScript regular expression without flags. Text after it, such as `(bare hex)`, is a note and is left out. A regex that holds a backtick needs a longer backtick run around it.
- A `|` in any cell, also inside a code span, is written `\|`, as GitHub's table syntax requires, and the script reads it as `|`: the regex `a|b` is written `` `a\|b` ``.
- The other two cells as written (Markdown), trimmed. Neither may be empty.

A missing section or table, a row with another number of cells, a table not ended by a blank line, a Pattern cell without a code span, a regex that does not compile, or a table without rows makes the script exit 1, and Step 5 stops.

## Defaulting + missing provider

- Missing `pr-platform` in registry → default to `ado` (back-compat for entries authored before this seam existed).
- `pr-platform` value with no matching `providers/{value}.md` file → workflow Step 1 STOPS and asks the user to add the provider (do not silently fall back).

## Currently shipped providers

| `pr-platform` | File | Tool surface |
| --- | --- | --- |
| `ado` | [ado.md](ado.md) | `az` + REST (`scripts/ado-rest.mjs`) |
| `github` | [github.md](github.md) | `gh` CLI + REST |
| `gitlab` | (not shipped) | TODO when first GitLab consumer requests it. Author per this contract, and add the platform's credential probe to `scripts/preflight.mjs`, which rejects any other platform with exit 1. |
