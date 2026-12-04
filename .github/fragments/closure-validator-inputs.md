- **repo-path** — workspace-relative path to the target repo (e.g. `repos/foo`), the same
  value the caller passed to `work-implementer`. Every `search` / `read` you perform MUST stay
  inside this path and `extra-scopes`, except `diffFile` and the `{toolkit-root}` files this
  prompt names. A hit in a workspace sibling the caller did NOT declare in scope is not a finding.
- **extra-scopes** (optional) — additional workspace-relative paths the caller declares in
  scope, for a change that deliberately spans repos (e.g. a file moved out of one repo into
  another — the old location is exactly what you should still be able to see). Absent or empty
  means `{repo-path}` only. Treat these exactly like `{repo-path}` for both reading and reporting.
- **scope** — currently always the string `all-changes-since-handoff`. Fixed for v0; a future
  extension may pass a narrower scope (e.g. one subsystem, one abstraction layer). Treat any
  other value as an error and refuse.
