# Issue-Tracker Provider Contract

Loaded by the main `/work` agent at Step 0 after registry resolution. Picks the matching provider file under this directory based on the registry `issue-tracker` field (default: `ado`).

> The `/work` workflow body NEVER calls a tracker SDK directly. It calls the abstract operations below; each provider file maps the operation to its concrete tools (`scripts/ado-rest.mjs`, `gh` CLI, etc.).

## Resolution

1. Read registry `<repo>.md` for the `issue-tracker` field. If absent, default to `ado`.
2. Load `{toolkit-root}/skills/work/providers/<issue-tracker>.md` once per session (where `{toolkit-root}` is the toolkit runtime directory SKILL.md Step 0 resolved).
3. All subsequent operations in `feature.md` / `bugfix.md` / `shared.md` / `steps/pr.md` resolve via the loaded provider.

If the field value has no matching file: STOP and surface the error to the user (do NOT silently fall back).

## Required operations (Minimal contract)

Every provider MUST implement all eight operations. Provider files render each as a labeled section with the exact concrete recipe.

| Operation | Inputs | Returns | Used by |
| --------- | ------ | ------- | ------- |
| `parseItemUrl` | URL string | `{ id, providerHint }` or `null` | `{toolkit-root}/scripts/parse-input.mjs` extension hint; Step 0 input resolution |
| `getItem` | item id | `{ id, title, body, type, parentId?, attachments[], comments[] }` | `feature.md` Step 1; `bugfix.md` Step 1 |
| `createItem` | `{ type, title, body, parentId? }` | `{ id, url }` | `feature.md` Step 1 (no-WI branch); `shared.md` Feature Gating (lifecycle item) |
| `addChildren` | `parentId`, `[{ title, body }]` | `[id, ...]` | `feature.md` Step 3 Split |
| `addComment` | item id, body | void | status updates; `shared.md` Implement step 1 (publishing the design, markdown) |
| `linkPR` | item id, PR url | void | `steps/pr.md` PR step |
| `commitMessageSuffix` | item id | suffix string appended to commit subject | `steps/pr.md` PR step |
| `prDescriptionLink` | item id | markdown line for PR description | `steps/pr.md` PR step |

### Type vocabulary

The workflow body uses three abstract types:

| Abstract | ADO concrete | GitHub concrete |
| -------- | ------------ | ---------------- |
| `feature` | `Deliverable` | `Issue` with label `feature` (or consumer-configured) |
| `bug` | `Bug` (or the consumer's equivalent type name) | `Issue` with label `bug` (or consumer-configured) |
| `task` | any other type (for example `Task`) | `Issue` with neither label |

Providers MUST map concrete → abstract in `getItem` (`type` field), returning `task` for any type that is neither `feature` nor `bug`, and accept `feature` / `bug` in `createItem`. SKILL.md On Start routes a `task` like a `feature`.

### Parent / child semantics

`parentId` and `addChildren` cover hierarchical work breakdown. Providers that do not have native hierarchy (e.g. GitHub Issues without sub-issues feature) MUST document the closest substitute (task-list checkbox in parent body, label convention, etc.) and implement `addChildren` accordingly — the workflow body trusts the abstraction.

## Standard registry shape

The workflow expects these registry fields per entry. Provider files MAY add provider-specific fields but MUST NOT remove these.

| Field | Required | Notes |
| ----- | -------- | ----- |
| `issue-tracker` | no | `ado` \| `github` \| custom; default `ado` |
| `incident-source` | no | optional path to a consumer-owned incident-fetch instruction file (see [Incident-source plugin slot](#incident-source-plugin-slot)) |
| `publish-design` | no | `true` posts the confirmed implementation spec to the tracked item via `addComment` (`shared.md` Implement step 1); default `false` keeps it local |
| `reviewers` | no | who reviews the PRs `/work` opens, in the PR host's terms; `steps/pr.md` PR step requests them on that host. A request stated in prose counts too |
| `pr-template` | no | path to the repo's PR description template, which the `steps/pr.md` PR step fills. A repo that wants a recording URL on its PRs asks for one here or in prose in the entry, with its conditions (for example "PRs of 200+ lines link a recording"); `steps/pr.md` Required info asks only then |

ADO-specific registry fields (`ado-wi`, `area-path`, `default-parent-wi`, etc.) live in `providers/ado.md`'s Registry section. GitHub-specific fields likewise in `providers/github.md`.

## Incident-source plugin slot

`/work bugfix` Step 1 ("Gather Information") supports an optional plugin: when registry has `incident-source: <path>`, the main agent loads that file in addition to fetching the tracked item.

Contract for an incident-source file (consumer-owned, never authored upstream):

- Path is registry-relative; the file lives under the consumer's own `.github/prompts/workflows/` (e.g. `workflows/incident/icm.md`, `workflows/incident/opsgenie.md`).
- The file MUST be a short instruction set telling the main agent how to fetch incident context (which MCP tool / CLI / URL pattern, which fields to extract, how to relate to the tracked item).
- The workflow body remains incident-system-agnostic. Adding a new internal incident system = drop a new file under the consumer's workflows + reference it in registry. No upstream toolkit change required.

If registry does NOT declare `incident-source`, Step 1 proceeds with only the tracked-item fetch + any context the user pasted.

## Available providers

| Value | File | Notes |
| ----- | ---- | ----- |
| `ado` | [ado.md](ado.md) | Azure DevOps Work Items via `az` + REST (`scripts/ado-rest.mjs`). Default. |
| `github` | [github.md](github.md) | GitHub Issues via `gh` CLI. |

To add a new provider: author `providers/<name>.md` implementing all eight operations and add a row above. Workflow body changes are NOT required.
