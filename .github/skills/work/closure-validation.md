# Closure Validation

Read this when `work-implementer` returns `overall: complete` or `overall: partial`.
[shared.md](./shared.md) Implement step 3 marks this dispatch MANDATORY and sends
you here for the contract.

Both validators run in a **single parallel dispatch**:
`work-closure-direction-validator` AND `work-closure-detail-validator`. They do
not see each other's output, which is deliberate.

## Record what actually changed

Before dispatching the validators, compare the working tree with the snapshots
[shared.md](./shared.md) Implement step 2 took:

`node "{toolkit-root}/scripts/work-snapshot.mjs" diff --repo-path <repo-path> --base tmp/work/<item-id>/snapshot-base.json --round-base tmp/work/<item-id>/snapshot-round.json --out-dir tmp/work/<item-id>`

It writes the full patch since the handoff to `tmp/work/<item-id>/diff.txt` and
prints `changed` (every file changed since the handoff) and `roundChanged` (only
what the latest dispatch changed), each as `[{ status, path, from? }]`,
workspace-relative like the arguments. `from` is the old path of a rename.
Changes that were already in the working tree before the handoff are not in it,
and new untracked files are. Run it before every validation round, including
after a fix round.

If a snapshot is missing or the diff fails (exit 1 or 2), STOP and Surface to
user with the error. Do not quietly fall back to the implementer's table: it is
the record this step exists to check. The user may choose to run validation on
the implementer's table anyway, marked unverified, or to restart the
implementation from a fresh snapshot.

What the snapshot cannot see: gitignored files, the contents of a nested
submodule (only its commit pointer), and the difference between the
implementer's edits and edits the user made in the same tree meanwhile, which
appear as the implementer's.

## Inputs

| Input | Value |
| ----- | ----- |
| `toolkit-root` | same value passed to the implementer |
| `repo-path` | same value passed to the implementer |
| `extra-scopes` | optional; additional workspace-relative paths that are in scope |
| `outputDir` | `tmp/work/<item-id>/` |
| `request` | the original user request that led to this work item |
| `implementerSummary` | the verbatim summary just returned |
| `specFile` | `tmp/work/<item-id>/spec.md`, the spec the implementer was dispatched with, including the Notes earlier fix rounds added |
| `changedPaths` | every `changed` entry from `work-snapshot.mjs diff`, as `<status> <path>` (`R <from> -> <path>` for a rename) |
| `roundChangedPaths` | detail validator only; every `roundChanged` entry, same form |
| `diffFile` | `tmp/work/<item-id>/diff.txt` |
| `oldForms` | detail validator only, optional but strongly recommended; the **Old form replaced** column from the spec's Touch Points |
| `scope` | `all-changes-since-handoff` |

### Why these inputs carry conditions

**`repo-path`** — Bounds every search the validators run; without it they grep
the whole workspace and report hits in sibling repos as missed edits.

**`extra-scopes`** — additional workspace-relative paths that ARE in scope, for a
change that deliberately spans repos — e.g. a file moved from one repo to
another, where the old location is the thing worth checking. Omit for a
single-repo change; omitting it keeps the search inside `repo-path`.

**`request`** — When the request contains a universal claim (`every X is …`,
`all Y are …`, `no Z does …`), spell out the SCOPE of that claim — which files /
which subsystem the claim covers — so the validator doesn't generalize it across
the whole repo (e.g. "every `v1.x.y` literal in the tree is fictional" must say
"only in `install/`, `scripts/`, `INSTALL.md`, `README.md`" if other dirs
intentionally carry their own version literals).

**`specFile`** — The confirmed spec is what the implementer was asked to do, and
it can give part of the job to someone else: the main agent runs the full test
suite, the user runs the manual cases. A validator that sees only `request`
judges the implementer against the whole job and reports that split as an
undeclared deviation; rated `confirmed` with `confidence=high` and `impact=low`,
it auto-bounces and costs an implementer round and a test run for nothing. With
the spec, work it gives elsewhere is not a finding, and a concern with the
design itself comes back as `unverifiable`, which reaches the user rather than
the implementer.

**`oldForms`** — copy the **Old form replaced** column from the spec's Touch
Points. `changedPaths` and the diff show a renamed file, but not a renamed symbol
or a relocated version literal inside an edited one, so without this the detail
validator has to guess what was renamed — and a rename it never identifies
produces zero checks that read as a clean result. The direction validator does
not take this input; it runs no mandatory checks.

**`changedPaths`, `roundChangedPaths` and `diffFile`** — the validators hold
`read` / `search` only, so they cannot run git themselves. The snapshot diff is
the record of what changed that does not depend on the implementer reporting
it. The detail validator compares `roundChangedPaths` with the "Files Modified"
table of the summary just returned: that table covers only the latest dispatch,
so comparing it with everything since the handoff would flag every earlier
round's files after a fix round. A file the implementer edited but left out
of its table is reported as an omission.

## After the validators return

Read [steps/closure-gate.md](./steps/closure-gate.md) and follow it: which section
files to read, the auto-bounce / surface-to-user gate per finding, and the bound on
fix rounds.
