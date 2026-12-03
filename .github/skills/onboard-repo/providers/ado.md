# ADO provider (onboard-repo)

Recipes for onboarding a repository hosted on Azure DevOps (`dev.azure.com` or `<org>.visualstudio.com`).

## URL detection

```regex
^https?:\/\/(?<org>[^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?(?<project>[^/]+)\/_git\/(?<repo>[^/?#]+)
^https?:\/\/dev\.azure\.com\/(?<org>[^/]+)\/(?<project>[^/]+)\/_git\/(?<repo>[^/?#]+)
```

Either regex matches → `provider = ado`.

## Registry fields produced

This provider populates:

| Key | Source |
| --- | --- |
| `pr-platform` | Literal `ado`. |
| `repo-guid` | `getRepoMetadata`. |
| `ado-repo` | `org: <org>, project: <project>` from `parseRepoUrl`. |
| `ado-wi` | Default to `ado-repo`; user may override if work items live in a different ADO org or project. |
| `area-path` | `resolveOwnership` (from WI link or direct input). |

Provider does NOT set: `build`, `frameworks`, `coding-standards`, `icm-teams`, `kusto`, `bot-identity-ids`, `feature-gating`, `pr-template`. Those are marked `TODO` by the orchestrator's generic step.

Every recipe below runs `{toolkit-root}/scripts/ado-rest.mjs`, which authenticates with an `az` bearer token: `az` must be signed in to the org's tenant. For sovereign clouds add `--resource-guid <ado-resource-guid>` to every call.

## parseRepoUrl

Apply either `URL detection` regex; emit:

```jsonc
{
  "host": "<dev.azure.com or {org}.visualstudio.com>",
  "org": "<org>",
  "project": "<project>",
  "repoName": "<repo>",
  "cloneUrl": "https://<host>/<org-or-DefaultCollection-path>/<project>/_git/<repo>"
}
```

Use the **same URL form** the user pasted for `cloneUrl` (do not rewrite `dev.azure.com` ↔ `*.visualstudio.com`) so the submodule remote matches their existing checkouts.

## getRepoMetadata

```text
node "{toolkit-root}/scripts/ado-rest.mjs" get-repo --org <org> --project <project> --repo-name <repoName>
```

Prints `{ id, name, defaultBranch }`. Values used by the registry entry:

| Standard field | Source |
| --- | --- |
| `repo-guid` | `id` (the GUID) |
| `defaultBranch` | `defaultBranch` → strip `refs/heads/` |

## resolveOwnership

ADO ownership = `System.AreaPath` on a representative work item.

Two input modes:

1. **User pastes a WI link**: extract WI id via `node "{toolkit-root}/scripts/parse-input.mjs" "<link>"` (returns `{ type: "wi", id, org, project }`). Fetch the WI:

   ```text
   node "{toolkit-root}/scripts/ado-rest.mjs" get-work-item --org <org> --project <project> --id <wiId>
   ```

   with the `org` / `project` from the WI link. Read `areaPath`.

2. **User pastes a raw area-path string** (e.g. `OS\Core\CMD\AVD\Management`): use directly.

Return:

```jsonc
{
  "kind": "area-path",
  "value": "<resolved or raw area-path>",
  "registryKey": "area-path"
}
```

If neither is supplied, return `value = "TODO"` and prompt user to fill the registry entry later.

## registryTemplate

After the generic header (name, path, tech, branch), the provider's block:

```markdown
| pr-platform | `ado` |
| repo-guid | `<guid>` |
| ado-repo | org: `<org>`, project: `<project>` |
| ado-wi | org: `<org>`, project: `<project>` |
| area-path | `<area-path or TODO>` |
| build | `TODO` |
| coding-standards | `TODO` |
| feature-gating | `TODO` |
| icm-teams | `TODO` |
| kusto | cluster: `TODO`, db: `TODO`, filter: `TODO` |
| publish-design | `false` |
```

The orchestrator may append `monorepo`, `bot-identity-ids`, and other optional rows from user input.
