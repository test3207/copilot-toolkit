# Registry entry and index row

Read at Step 5 of the onboard-repo skill, once the provider has resolved the repo metadata and ownership; Step 6 uses the index row.

## Step 5: Create registry entry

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

   Write `coding-standards` as paths ([coding-standards SKILL.md](../../coding-standards/SKILL.md) defines the field), keeping the literal `{toolkit-root}`: `common.md` as shown; then the language file in the same directory for each language of the tech stack the toolkit ships one for (`typescript.md` for TypeScript or JavaScript, `csharp.md` for C#); then `repos/<repoName>/.github/copilot-instructions.md` if the submodule has that file, and `repos/<repoName>/.github/instructions/*.instructions.md` if it has that directory. The user can add the repo's other standards files later.

   If the submodule has architecture, decision-record, contributing or testing-guide documents, add a `design-docs` row after `coding-standards`, with paths in the same form (for example `repos/<repoName>/ARCHITECTURE.md`, `repos/<repoName>/docs/adr/*.md`, `repos/<repoName>/CONTRIBUTING.md`). `/pr-review` gives them to its design reviewer as the repo's conventions. Omit the row when there are none: `/pr-review` then looks in fixed locations itself.

2. **Provider block**: insert the table rows from the provider's **registryTemplate** section verbatim (with substituted values).

3. **Optional rows** (ask user; omit if unknown): `monorepo`, `bot-identity-ids`, `pr-template`, `frameworks`, `reviewers` (who `/work` asks to review its PRs, in the PR host's terms, for example `@copilot` on GitHub).

4. **Source Paths section** (optional): if the user knows a monorepo layout, append a `## Services` table mirroring an existing entry. Otherwise skip.

## Step 6: Update registry index

Append a row to `.github/prompts/workflows/registry/index.md` Repos table:

```markdown
| <repoName> | `repos/<repoName>` | <tech> | <pr-platform> | <ado-repo-org-or-empty> | <ado-wi-org-or-empty> |
```

For non-ADO providers, leave the ADO columns empty (`-`).
