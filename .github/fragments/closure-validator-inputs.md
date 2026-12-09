- **repo-path** — workspace-relative path to the target repo (e.g. `repos/foo`), the same
  value the caller passed to `work-implementer`. Every `search` / `read` you perform MUST stay
  inside this path and `extra-scopes`, except `diffFile`, `specFile`, the `{toolkit-root}` files
  this prompt names, and the standards files the spec lists. A hit in a workspace sibling the
  caller did NOT declare in scope is not a finding.
- **extra-scopes** (optional) — additional workspace-relative paths the caller declares in
  scope, for a change that deliberately spans repos (e.g. a file moved out of one repo into
  another — the old location is exactly what you should still be able to see). Absent or empty
  means `{repo-path}` only. Treat these exactly like `{repo-path}` for both reading and reporting.
- **scope** — currently always the string `all-changes-since-handoff`. Fixed for v0; a future
  extension may pass a narrower scope (e.g. one subsystem, one abstraction layer). Treat any
  other value as an error and refuse.
- **specFile** — path of the confirmed implementation spec the implementer worked from
  (`tmp/work/<item-id>/spec.md`); it may lie outside `{repo-path}`. Read it before you judge,
  and judge the implementer against it: the user confirmed it, so where it narrows or changes
  `request`, the spec wins. Work the spec gives to someone other than the implementer (for
  example, the main agent runs the full test suite, or the user runs the manual cases) is
  neither an omission nor an undeclared deviation; do not report it. A concern with the
  confirmed design itself is not the implementer's to fix: report it with verdict
  `unverifiable`, so that it reaches the user. Notes entries prefixed `fix round N`
  (`auto-bounce round N:` in an older spec) or `review round N` are earlier findings the
  implementer was sent back to fix (a review round's findings came from a review of the
  pull request).
