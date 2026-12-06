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
after an auto-bounce.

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
| `specFile` | `tmp/work/<item-id>/spec.md`, the spec the implementer was dispatched with, including any Notes an auto-bounce added |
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
round's files after an auto-bounce. A file the implementer edited but left out
of its table is reported as an omission.

## Reading the results

Always read `{outputDir}/51-detail.md`. Read `{outputDir}/50-direction.md` when
its compact summary reports `Findings` > 0.

The compact summaries carry counts only — they cannot tell you which finding to
act on. Applying the gate per finding requires that finding's `confidence`,
`impact`, and one-line description, and none of those are in the summary.

## The gate, per finding

- **Auto-bounce**: finding has `confidence=high AND impact=low` AND its verdict is
  not `unverifiable`. Re-dispatch `work-implementer` with the finding appended to
  the spec's Notes section. Two exclusions, and both answer the same question —
  is the implementer the party who can act on this:
  - `overall: partial` forbids auto-bounce outright, whatever the confidence and
    impact; the unfinished remainder is the user's call.
  - An `unverifiable` finding is the validator reporting something it could not
    resolve, so resolving it is yours — after you surface it, not instead of
    surfacing it. It falls into the branch below like any other non-auto-bounce
    finding; when you present it, name the move it will take: re-dispatch with
    `oldForms` or `extra-scopes` when the validator could not reach the subject,
    clarify the `request` scope when it could not tell whether a retention was
    deliberate, or a call only the user can make, such as a concern with the
    confirmed spec itself. Sending any of those to the implementer instead
    wastes a bounce round on a party who cannot act on it.
- **Surface to user** (stop): every other combination. Present the implementer
  summary AND the validator findings (counts per severity per validator + brief
  one-line description per finding, with paths to the full section files at
  `{outputDir}/50-direction.md` and `{outputDir}/51-detail.md`). Wait for the
  user's response before doing anything else.

## Auto-bounce is bounded

Closure validation re-runs after each bounce, so without a cap a validator and an
implementer that disagree will loop:

- Record each bounce where it survives. A bounce already appends its finding to
  the spec's Notes section; prefix that entry `auto-bounce round N:`. The section
  files are fixed-path and each round overwrites the last, so they cannot carry
  this history, and conversation state is exactly what a long disagree-loop
  session loses.
- Before auto-bouncing anything, read the spec's Notes section and count the
  existing `auto-bounce round N:` entries. That count, not your memory of this
  session, is the authority. At most **2** rounds per work item; on the 3rd, stop
  and Surface to user regardless of confidence and impact.
- Never auto-bounce the same finding twice. If a Notes entry already records
  substantially the same finding, it is no longer auto-bounceable — Surface to
  user with both the Notes entry and the new report.
