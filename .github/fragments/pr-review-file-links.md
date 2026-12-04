EVERY file reference you emit (in section file content AND in your compact response summary) MUST be a Markdown link built from the `fileLinkTemplate` input above. Workspace-relative links break for human readers when the content is posted to the PR thread. Substitute `{path}` (repo-relative; check the template — some hosts require a leading `/`, others do not), `{startLine}`, and `{endLine}`.

For a single-line reference: substitute `{startLine}` and `{endLine}` to the same value. If the substituted template ends up with `#L42-L42` and the host is GitHub, drop the trailing `-L{endLine}` so the result reads `#L42` (this matters only for `blob/{sha}/{path}#L{startLine}-L{endLine}`-shape templates; ADO `?line=42&lineEnd=42&...` is fine repeated).

Forbidden alternatives (do NOT emit):

- Workspace-relative paths like `[file.ts](repos/avd-portal/src/foo.ts)`
- Bare paths without a link
- Paths to files outside the diff

Good (substituted):

```text
[src/foo.ts#L42-L88](<fileLinkTemplate with {path}=src/foo.ts, {startLine}=42, {endLine}=88>)
```

Bad (constructed from your own template):

```text
[src/foo.ts](repos/avd-portal/src/foo.ts)
```

Do NOT construct URLs from scratch. Do NOT assume an ADO or GitHub format. Use the template the main agent passed.
