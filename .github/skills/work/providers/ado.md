# Provider: ADO (Azure DevOps Work Items)

Concrete implementation of the issue-tracker contract for Azure DevOps. Default provider when registry omits `issue-tracker`.

Every operation runs `{toolkit-root}/scripts/ado-rest.mjs` from the terminal. It authenticates with an `az` bearer token, so `az` must be installed and signed in to the tenant of the work-item org. If a call exits non-zero (2 usage, 3 no token, 4 HTTP error), STOP and show its message. Never continue on a tracked item that was not fetched. For sovereign clouds add `--resource-guid <ado-resource-guid>` to every call.

Write HTML bodies and comments to a file under `tmp/work/<item-id>/` and pass the path; the scripts read bodies only from files.

## Required registry fields

| Field | Notes |
| ----- | ----- |
| `ado-wi.org`, `ado-wi.project` | Org + project for WI ops |
| `area-path` | Used to match WI back to repo during input resolution; also set on items this provider creates |
| `default-parent-wi` | (optional) parent WI id used when `createItem(parent=null, type=feature)` and user does not supply one |
| `ado-repo.org` | The repository's org; `linkPR` compares it with `ado-wi.org` |

`ado-wi-server` and `ado-repo-server` from older registry entries are ignored.

## Operations

In every recipe, `<wi>` stands for `--org <ado-wi.org> --project <ado-wi.project>`.

### `parseItemUrl(url)`

Match patterns:

- `https://<org>.visualstudio.com/<project>/_workitems/edit/<id>`
- `https://dev.azure.com/<org>/<project>/_workitems/edit/<id>`

Return `{ id, providerHint: "ado", org, project }`. Otherwise `null`.

`{toolkit-root}/scripts/parse-input.mjs` already covers these patterns and returns `type: "wi"`; treat that as the ADO provider hint. (Note: a GitHub issue URL also returns `type: "wi"` -- provider selection is registry-driven via the `issue-tracker` field, so `type: "wi"` alone does NOT imply ADO; this hint applies only once the registry has selected the ADO provider.)

### `getItem(id)`

`node "{toolkit-root}/scripts/ado-rest.mjs" get-work-item <wi> --id <id>` prints
`{ id, url, type, title, state, areaPath, description, reproSteps, parentId, attachments[], pullRequests[], comments[] }`.

Map response:

| Abstract field | Source |
| -------------- | ------ |
| `title` | `title` |
| `body` | `description` (HTML) + `reproSteps` (Bug only) |
| `type` | `type` → `Deliverable` ⇒ `feature`, `Bug` (or the consumer's equivalent type name) ⇒ `bug`, any other type ⇒ `task` |
| `parentId` | `parentId` (from the `System.LinkTypes.Hierarchy-Reverse` relation) |
| `attachments` | `attachments` — `{ name, url }` |
| `comments` | `comments` — `{ author, created, text }` |

### `createItem({ type, title, body, parentId? })`

`node "{toolkit-root}/scripts/ado-rest.mjs" create-work-item <wi> --type <Deliverable|Bug> --title="<title>" --body-file <html file> [--area-path "<area-path>"] [--parent-id <parentId or default-parent-wi>]`

- `--type`: map abstract `feature` → `Deliverable`, `bug` → `Bug` (or the consumer's equivalent type name).
- The body lands in `Microsoft.VSTS.TCM.ReproSteps` for `Bug` and in `System.Description` otherwise.
- `--area-path`: the registry `area-path`, so the item lands in the repo's area. Omit it when the registry has none or `TODO`, or when it does not start with `<ado-wi.project>`: ADO rejects an area path from another project.
- `--parent-id`: `parentId`, or `default-parent-wi` when `type=feature` and the parent is omitted.

Prints `{ id, url }`.

### `addChildren(parentId, items[])`

Run `create-work-item` once per child with `--parent-id <parentId>` and `--type` set to the type the project uses for sub-tasks (commonly `Task`; ask the user once if the project has none by that name). Returns the created ids in order.

### `addComment(id, body)`

`node "{toolkit-root}/scripts/ado-rest.mjs" comment-work-item <wi> --id <id> --body-file <file> [--format markdown]` prints `{ commentId }`. The body is HTML unless `--format markdown` is given; a published spec is markdown, so pass it.

### `linkPR(itemId, prUrl)`

- IF `ado-repo.org == ado-wi.org` (same org): `node "{toolkit-root}/scripts/ado-rest.mjs" link-pr <wi> --id <itemId> --pr-id <prId>`, with `<prId>` from the `create-pr` output (or the last path segment of `prUrl`), adds the pull-request artifact link and prints `{ linked, alreadyLinked }`. It is idempotent.
- ELSE (cross-org — repo and WI live in different ADO orgs / tenants): an artifact link cannot cross orgs. Paste `prUrl` into the WI as one comment via `addComment`, and the WI URL into the PR description.

### `commitMessageSuffix(itemId)`

Return `(WI-<itemId>)`. Keep it in the PR title too: ADO's default merge commit message is `Merged PR <id>: <title>`.

### `prDescriptionLink(itemId)`

Return markdown like:

```markdown
- Work Item: [<itemId>](https://dev.azure.com/<ado-wi.org>/<ado-wi.project>/_workitems/edit/<itemId>)
```

(Use `<org>.visualstudio.com` form if the consumer's other URLs already use it; either resolves.)

### `requestReview(prId, reviewers)`

`ado-rest.mjs` has no reviewer operation: ADO adds a reviewer by identity id, and finding that id from a name or e-mail needs an identity lookup this provider does not run. Name the reviewers in your report and ask the user to add them on the PR page (the `url` that `create-pr` printed). Reviewers a branch policy requires are added by ADO itself and need no request.

## Area-path matching (Step 0)

Used by the main agent during input resolution to associate a WI with a registered repo:

1. Read `areaPath` from `getItem`. No registry entry is matched yet, so take `<wi>` from the work-item URL (`parse-input.mjs` returns its `org` and `project`). For a bare id there is no org to query: ask the user which repo it belongs to.
2. Match the area path against each registry entry's `area-path` value (longest-prefix wins).
3. IF no match: ask the user which repo to use.

## Cross-org gotcha

If the consumer's repo lives in a different ADO org than the WI:

- One `az` sign-in serves both orgs only when they share a tenant. Otherwise switch tenants (`az login --tenant <id>`) between WI and repo calls.
- `linkPR` cannot add an artifact link across orgs; use the manual cross-paste described above.
- If your consumer hits a cross-org shape not yet documented here, capture the registry shape in a comment so future readers don't re-discover it.
