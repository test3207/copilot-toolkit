EVERY file reference you emit (in section file content AND in your compact response summary) MUST be a Markdown link built from one of the two template inputs above. Workspace-relative links break for human readers when the content is posted to the PR thread. Pick the template by the file:

- A file the PR changes (it has a `diff --git` header in `diff.txt`): `fileLinkTemplate`.
- Any other file in the reviewed repo (a caller, a peer, similar code, a convention document): `repoFileLinkTemplate`, which opens the file at the PR head. If you are unsure whether the PR changes a file, use this one: it opens every file in the repo.
- A file outside the reviewed repo (for example a design document kept elsewhere in the workspace) has no template: write its path as inline code, with no link.

Substitute `{path}` (repo-relative, no leading `/`: a template whose host needs one already has it), `{startLine}`, and `{endLine}`. The link text is that same repo-relative path with its lines, `{path}#L{startLine}` or `{path}#L{startLine}-L{endLine}`, never a description or a bare file name: the main agent copies the links of your summary into the Action Items as they are.

For a single-line reference: substitute `{startLine}` and `{endLine}` to the same value. If the substituted template ends up with `#L42-L42` and the host is GitHub, drop the trailing `-L{endLine}` so the result reads `#L42` (this matters only for `blob/{sha}/{path}#L{startLine}-L{endLine}`-shape templates; ADO `?line=42&lineEnd=42&...` is fine repeated).

Forbidden alternatives (do NOT emit):

- Workspace-relative paths like `[file.ts](repos/avd-portal/src/foo.ts)`
- Bare paths without a link (except a file outside the reviewed repo, as above)
- A `fileLinkTemplate` link to a file the PR does not change: on some hosts that link is scoped to the PR's changed files and does not open the file

Good (substituted):

```text
[src/foo.ts#L42-L88](<fileLinkTemplate with {path}=src/foo.ts, {startLine}=42, {endLine}=88>)
```

Bad (constructed from your own template):

```text
[src/foo.ts](repos/avd-portal/src/foo.ts)
```

Do NOT construct URLs from scratch. Do NOT assume an ADO or GitHub format. Use the templates the main agent passed.
