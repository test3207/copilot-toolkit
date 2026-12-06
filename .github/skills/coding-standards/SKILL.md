---
name: coding-standards
description: Shared coding standards (style, accessibility, error handling, security, language-specific rules) consumed on demand by other tools' implementer subagents. Not user-facing; loaded explicitly by the requesting agent based on a per-repo file list declared in the consumer's registry.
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
order. Every entry is a path:

- a file of this skill is `{toolkit-root}/skills/coding-standards/<file>`;
- any other file is a path relative to the workspace root, the directory the session
  runs in, such as `repos/foo/.github/copilot-instructions.md` (a file at the
  workspace root itself is `./<file>`). A `*` matches several files.

```text
| coding-standards | `{toolkit-root}/skills/coding-standards/common.md`, `{toolkit-root}/skills/coding-standards/typescript.md`, `repos/foo/CONTRIBUTING.md` |
```

`/onboard-repo` writes this field from the repo's tech stack. `TODO`, or no field,
means no list.

## Resolution

The skill that dispatches the readers (`/work`, `/pr-review`) resolves the list once,
before dispatch: it expands each `*` and passes the resulting paths in order. It keeps
`{toolkit-root}` in every path, including the paths a `*` expands to: each reader
agent receives `toolkit-root` and replaces the placeholder when it opens the file, and
a `/work` spec posted to a tracked item then carries no machine-local directory. A
reader agent reads each path as given and never prepends a directory.

An entry that is not a path is an older form. Read it as it was meant for this run,
then tell the user the value to write instead in the file that supplied the list (the
registry entry, or `.github/pr-review.json`), and write it there if they agree (that
file is the consumer's):

- a bare file name (`common.md`) meant `{toolkit-root}/skills/coding-standards/common.md`;
- `See <file>` meant `<file>` at the root of the repo (`<path>/<file>`, `path` being
  the repo's path in the workspace);
- a Markdown link means its target, relative to the file that holds the link.
