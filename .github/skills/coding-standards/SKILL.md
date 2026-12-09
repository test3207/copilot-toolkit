---
name: coding-standards
description: Shared coding standards (style, accessibility, error handling, security, language-specific rules), and the contract of the registry coding-standards field that lists them with a repo's own standards files. Not user-facing; /work and /pr-review resolve the field and their reader agents load the files.
user-invocable: false
disable-model-invocation: true
---

# Coding Standards

Generic coding standards split by scope. The reader agents (`work-implementer`,
`work-closure-detail-validator`, `pr-quality-checker`) receive the per-repo list of
standards files from the consumer's registry, which may name the files below and the
repo's own standards files.

## Files

| File | Scope |
| ---- | ----- |
| [common.md](./common.md) | All repositories regardless of tech stack — style, accessibility, error handling, security. |
| [typescript.md](./typescript.md) | TypeScript / React repositories. Loads after `common.md`. |
| [csharp.md](./csharp.md) | C# / .NET repositories. Loads after `common.md`. |

## The `coding-standards` field

A consumer's registry entry (in `/pr-review` derive mode, the reviewed repo's
`.github/pr-review.json`) lists the standards files that apply to the repo, in load
order. Every entry is a path (use `/`, also on Windows):

- a file of this skill is `{toolkit-root}/skills/coding-standards/<file>`;
- any other file is a path relative to the workspace root, the directory the session
  runs in, such as `repos/foo/.github/copilot-instructions.md` (a file at the
  workspace root itself is `./<file>`). A `*` matches several files.

```text
| coding-standards | `{toolkit-root}/skills/coding-standards/common.md`, `{toolkit-root}/skills/coding-standards/typescript.md`, `repos/foo/CONTRIBUTING.md` |
```

`/onboard-repo` writes this field from the repo's tech stack. `TODO`, or no field,
means the default list: `{toolkit-root}/skills/coding-standards/common.md`, then the
language file of this skill for each language the change touches, by file extension
(`typescript.md` for `.ts/.tsx/.js/.jsx/.mjs/.cjs`, `csharp.md` for `.cs`). `/pr-review`
takes the extensions from the diff, `/work` from the files in the spec's Touch Points.

## Resolution

The skill that dispatches the readers (`/work`, `/pr-review`) resolves the list once,
before dispatch: it expands each `*` (in name order) and passes the resulting paths in
order. A path that does not exist, or a `*` that matches nothing, is left out and
named to the user. It keeps
`{toolkit-root}` in every path, including the paths a `*` expands to: each reader
agent receives `toolkit-root` and replaces the placeholder when it opens the file, and
a `/work` spec posted to a tracked item then carries no machine-local directory. A
reader agent reads each path as given and never prepends a directory. `/pr-review` gives
a file of the reviewed repo as its absolute path in the PR worktree instead
([its Step 6](../pr-review/steps/analyze.md#step-6-intent-analysis)).

Classify each entry before resolving it. A Markdown link and an entry starting with
`See ` are older forms even when they contain `/`, and so is an entry without `/` (a
bare file name); every other entry is a path. Read an older form as it was meant for this run
and tell the user the value to write instead in the file that supplied the list (the
registry entry, or `.github/pr-review.json`). That file is the consumer's: `/work`
writes the new value there only if the user agrees, and `/pr-review`, which changes no
consumer file, only names it in its final report (also with `--auto`). The older forms:

- a bare file name (`common.md`) meant `{toolkit-root}/skills/coding-standards/common.md`;
- `See <file>` meant `<file>` at the root of the repo (`<path>/<file>`, `path` being
  the repo's path in the workspace);
- a Markdown link means its target, relative to the file that holds the link.

A bare file name this skill does not ship cannot be resolved: leave it out and name
it to the user.

If nothing is left of a list after resolution, use the default list instead and say so;
it always holds `common.md`, so a reader never receives an empty list.
