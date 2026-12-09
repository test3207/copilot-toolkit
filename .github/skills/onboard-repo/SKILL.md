---
name: onboard-repo
description: Onboard a new repository as a git submodule with a registry entry and host-aware metadata. Dispatches to a VCS-host provider (ADO / GitHub / generic git) for URL parsing, repo metadata, and ownership resolution. Use when asked to onboard a repo, add a submodule, register a new repo for the toolkit, or mount an external project.
argument-hint: "[repo URL]"
---

# Onboard Repo

Add a new repository as a git submodule with a registry entry. Host-agnostic body; VCS-host-specific recipes (URL detection, parseRepoUrl / getRepoMetadata / resolveOwnership / registryTemplate) come from a provider file under [providers/](./providers/).

## When to use this skill

- The caller says "onboard repo <url>", "add a submodule", "register this repo", or runs `/onboard-repo [url]`.
- The consumer has writable `.github/prompts/workflows/registry/` directory and a `.github/prompts/workflows/registry/index.md` to append a row to.

When NOT to use it:

- The repo is already a submodule and only needs registry-metadata edits — open `.github/prompts/workflows/registry/<repo>.md` directly.
- The caller wants to remove or rename a submodule — that lives in a separate workflow / consumer prompt; this skill only handles initial onboarding.

## Inputs

Ask the user for:

1. **Repo URL** (required) — e.g. `https://github.com/<owner>/<repo>`, `https://<org>.visualstudio.com/<project>/_git/<repo>`, `dev.azure.com/<org>/<project>/_git/<repo>`, or `git@<host>:<group>/<repo>.git`.
2. **Tech stack** (required) — e.g. `C#`, `TypeScript`, `Python`, `Go`, `Markdown`. Free-form (registry just records it).
3. **Ownership input** — provider-dependent. ADO: an `area-path` string or a sample WI link. GitHub: nothing (auto-resolved from CODEOWNERS if present). Generic git: skipped (`TODO`).

## Quick Reference

| Item | Value |
| ---- | ----- |
| Skill version | `v1.6` (skill conversion of onboard-repo tool v2.0; own `/onboard-repo` entry in v1.1; no MCP in v1.2; `coding-standards` written from the tech stack in v1.3; `design-docs` written from the repo's design documents in v1.4; one `toolkit-root` test and a not-built STOP in the source copy in v1.5; the optional `reviewers` row in v1.6) |
| Providers | [providers/ado.md](./providers/ado.md), [providers/github.md](./providers/github.md), [providers/generic-git.md](./providers/generic-git.md). Add a new file under `providers/` for new hosts; no workflow edits required. |
| Subagents | None — all steps sequential / deterministic. |
| Hand-off | Step 7 dispatches [`distill-submodule-rules`](../distill-submodule-rules/SKILL.md) to surface the submodule's own Copilot rules in the host workspace. |

## Steps

### 0. Resolve provider

This skill is its own entry point.

<!-- include: toolkit-root-resolution.md --> Unbuilt source copy (the build replaces this line): if you are running this skill from this file, not reading it to edit or review it, the toolkit runtime is not in use. STOP and tell the user to run `node .copilot-toolkit/install/init.mjs --build` (self-hosted toolkit checkout: `node install/init.mjs --build` from its root).

Read [providers/_index.md](./providers/_index.md). Walk the dispatch list in order; first provider whose `URL detection` regex matches the user-supplied URL wins.

If no provider matches and the URL does not look like a git remote at all, STOP and ask the user for a valid URL. If the URL parses but no host-specific provider matches, fall back to `generic-git`.

Load `providers/{provider}.md`. It defines `parseRepoUrl`, `getRepoMetadata`, `resolveOwnership` and `registryTemplate` recipes used in the steps below.

### 1. Parse URL (provider)

Run the **parseRepoUrl** recipe. Produce the standard `repoInput` object (`host`, `org`, `project`, `repoName`, `cloneUrl`) documented in [providers/_index.md](./providers/_index.md).

### 2. Add submodule (generic)

Ask the user for the working branch (`develop`, `main`, or other) first, then run the deterministic git glue in one call (adds the submodule under `repos/<repoName>`, sets `ignore = all`, and pins the branch):

```text
node "{toolkit-root}/scripts/add-submodule.mjs" --name <repoInput.repoName> --clone-url <repoInput.cloneUrl> --branch <branch>
```

Prints `{ name, path, cloneUrl, branch }`.

### 3. Get repo metadata (provider)

Run the **getRepoMetadata** recipe. Record the platform identifiers it returns (`repo-guid` for ADO, `defaultBranch` for any provider, etc.) for use in the registry entry. If the recipe fails (for example `ado-rest.mjs` exits non-zero because `az` is not signed in to the org's tenant), STOP and show its message: a registry entry without these identifiers cannot drive `/pr-review` or `/work`.

### 4. Resolve ownership (provider)

Run the **resolveOwnership** recipe. It returns `{ kind, value, registryKey }`. If `value = "TODO"`, record it as a registry TODO and continue (do NOT block onboarding).

### 5. Create registry entry

Create `.github/prompts/workflows/registry/<repoName>.md` with:

1. **Generic header** (every entry):

   ```markdown
   # <repoName>

   | Key | Value |
   | ----- | ------- |
   | path | `repos/<repoName>` |
   | tech | `<tech stack>` |
   | branch | `<branch>` |
   | coding-standards | `{toolkit-root}/skills/coding-standards/common.md`, <more paths> |
   ```

   Write `coding-standards` as paths ([coding-standards SKILL.md](../coding-standards/SKILL.md) defines the field), keeping the literal `{toolkit-root}`: `common.md` as shown; then the language file in the same directory for each language of the tech stack the toolkit ships one for (`typescript.md` for TypeScript or JavaScript, `csharp.md` for C#); then `repos/<repoName>/.github/copilot-instructions.md` if the submodule has that file, and `repos/<repoName>/.github/instructions/*.instructions.md` if it has that directory. The user can add the repo's other standards files later.

   If the submodule has architecture, decision-record, contributing or testing-guide documents, add a `design-docs` row after `coding-standards`, with paths in the same form (for example `repos/<repoName>/ARCHITECTURE.md`, `repos/<repoName>/docs/adr/*.md`, `repos/<repoName>/CONTRIBUTING.md`). `/pr-review` gives them to its design reviewer as the repo's conventions. Omit the row when there are none: `/pr-review` then looks in fixed locations itself.

2. **Provider block**: insert the table rows from the provider's **registryTemplate** section verbatim (with substituted values).

3. **Optional rows** (ask user; omit if unknown): `monorepo`, `bot-identity-ids`, `pr-template`, `frameworks`, `reviewers` (who `/work` asks to review its PRs, in the PR host's terms, for example `@copilot` on GitHub).

4. **Source Paths section** (optional): if the user knows a monorepo layout, append a `## Services` table mirroring an existing entry. Otherwise skip.

### 6. Update registry index

Append a row to `.github/prompts/workflows/registry/index.md` Repos table:

```markdown
| <repoName> | `repos/<repoName>` | <tech> | <pr-platform> | <ado-repo-org-or-empty> | <ado-wi-org-or-empty> |
```

For non-ADO providers, leave the ADO columns empty (`-`).

### 7. Distill submodule rules

Run [`distill-submodule-rules`](../distill-submodule-rules/SKILL.md) with the just-onboarded `repoName`; that skill says why the host agent needs it and what it writes. When it reports "nothing to distill" (the repo has no agent rules), continue to Step 8.

### 8. Commit

```text
feat: onboard <repoName> submodule + registry entry (provider: <provider>)
```

Include the distilled `.github/instructions/repos-<repoName>.instructions.md` (if Step 7 produced one) in this same commit.

### 9. Report

Show:

- Submodule path + clone URL + pinned branch.
- Registry file path + which fields are TODO.
- Provider used + any provider-specific caveats (e.g. "`/work` not available for `generic-git`; author a provider first").
- Distillation output path + source-snapshot sha (or "nothing to distill" if the submodule has no agent rules).
- Suggested next steps (fill TODOs as you work in the repo).

## Rules

- Skill body is HOST-AGNOSTIC. Any VCS-host-specific recipe (URL detection, repo metadata, ownership) belongs in `providers/<name>.md`, never in the steps above.
- This skill declares no `tools`; the session's tool policy applies.
- `generic-git` is always last in the dispatch order and matches any URL that looks like a git remote.

## References

- [providers/_index.md](./providers/_index.md) — provider contract (required sections, `repoInput` shape, `resolveOwnership` shape, dispatch order, defaulting).
- [providers/ado.md](./providers/ado.md) — ADO provider (`az` + REST; WI-or-area-path ownership).
- [providers/github.md](./providers/github.md) — GitHub provider (`gh` CLI primary; CODEOWNERS-based ownership).
- [providers/generic-git.md](./providers/generic-git.md) — fallback provider for any git remote.
- [../distill-submodule-rules/SKILL.md](../distill-submodule-rules/SKILL.md) — host-side rule distillation invoked from Step 7.
