# Shared: Feature Gating Decision → Implement → Test → PR

Shared steps for both Feature and Bug workflows. Read after type-specific analysis is confirmed.

The main agent does NOT load coding-standards or feature-gating execution detail
from here — the `work-implementer` subagent loads those in its own window.

---

## Feature Gating Decision (Phase 3.5)

IF repo registry has `feature-gating` field, decide WITH USER which scenario
applies. Do NOT read the gating execution doc — record only the decision in the
spec; the implementer will read the execution doc on its side.

| Scenario | Decision to record in spec |
| -------- | -------------------------- |
| New control | Create lifecycle tracked item via provider `createItem({ type: "feature", title, body })` now; record gate name + flight name + item id |
| Reuse existing control | Look up the gate from existing FeatureMapping; record existing name + item id |
| Retiring a control | Record which control to remove |

The lifecycle item MUST be created by the main agent (subagent has no provider tool access).

---

## Implement

Who edits is set by the SKILL.md MANDATORY table: a confirmed Light change (a
one-line typo, a single-value config tweak) inline and without a spec, every other
depth through `work-implementer` with the steps below. Before the item's first edit
(a review round stays on the PR branch), branch from the fetched target; when this
run resumes the same item, add `--resume` and reuse the branch its spec records:
`node "{toolkit-root}/scripts/feature-branch.mjs" --repo-path <repo-path> --target <branch> --branch <feature-branch>`.
On a non-zero exit, Surface to user with its output, which says what stopped it;
quote the spec's lines from that tree (self-hosting: `steps/spec-template.md`).

### 1. Write spec to `tmp/work/<item-id>/spec.md`

`tmp/work/` self-ignores (see SKILL.md Working dir); create `tmp/work/.gitignore`
first if it is missing. The spec is a working file: `work-implementer` and the
closure validators read it, a `blocked` resolution updates it, and each fix round
after closure validation is recorded in Notes. Say in it who does what the
implementer does not (for example, the main agent runs the full test suite, or the
build of a self-hosting entry): the validators judge the implementer
against the spec.

Write it from the template in [steps/spec-template.md](./steps/spec-template.md);
read that file now. It also says how to fill **Old form replaced** and **Coding
standards**, and who runs the build of a self-hosting entry.

**Publish the confirmed design (opt-in).** Only when the registry entry has
`publish-design: true`, a tracked item exists, and the user did not decline at the
confirm gate (feature.md §2.3, bugfix.md §3.1): right after writing the spec, post
it as written to the item with provider `addComment(itemId, <spec file>)`, before
the first dispatch. That frozen copy is the design record that stays with the
item; the local spec keeps changing (Notes, `blocked` updates) and is not posted
again. A design that goes back through the confirm gate is published again after
the new confirmation. Never truncate: if the host rejects the comment (its size limit
is in the provider file) or the call fails, tell the user, keep the local spec, and
continue. Publication never blocks implementation. With
`publish-design` absent or `false`, or with no tracked item, nothing is posted.

### 2. Dispatch `work-implementer`

Record the working tree before dispatching, so closure validation can learn what
the implementer changed without relying on its own report:

- Before the **first** dispatch for this item only:
  `node "{toolkit-root}/scripts/work-snapshot.mjs" take --repo-path <repo-path> --out tmp/work/<item-id>/snapshot-base.json`.
  Never retake it: every round is measured from the original handoff.
- Before **every** dispatch, including the first, a re-dispatch after `blocked`,
  and every fix round:
  `node "{toolkit-root}/scripts/work-snapshot.mjs" take --repo-path <repo-path> --out tmp/work/<item-id>/snapshot-round.json`.

If `take` fails (exit 1, for example `repo-path` is not a git work tree), STOP
and Surface to user before dispatching.

Pass in the prompt: `toolkit-root` (from main agent), `spec-path`, `repo-path`, `registry-path`, `coding-standards`
(the spec's resolved paths), `feature-gating-file` (or `N/A`), `anti-patterns-file`
(`{toolkit-root}/skills/work/anti-patterns/design.md`). The implementer reads
files, edits, builds (unless the spec gives the build to someone else), runs UTs,
audits DAP-07/08, and returns a compact summary.

### 3. Review the returned summary

The implementer reports its outcome in an `overall:` field.

- IF `overall: blocked` -> resolve the cited question (read the cited file range
  yourself, or ask user) then re-dispatch with an updated spec. Do NOT escalate
  to "I'll write the code myself" — that defeats the context-isolation gain.
- IF `overall: partial` -> closure validation still fires, against what was
  actually done. Afterwards always **Surface to user**: present the validator
  findings together with the remainder the implementer did not finish; the
  remainder is a user decision, not a validator finding.
- IF `overall: complete` -> closure validation fires.

<!-- layer 4 (toolkit #24): closure validation runs before the user hears "done". This step owns the rule; SKILL.md and closure-validation.md point here. -->

**On `complete` and on `partial` only — MANDATORY: closure validation before user
acknowledgement.** Read [closure-validation.md](./closure-validation.md) and
follow it; it owns the dispatch inputs and sends you on to `steps/closure-gate.md`
for which section files to read, the auto-bounce / surface-to-user gate, and the
bound on fix rounds. The
`blocked` branch does not trigger closure validation — there is nothing finished
to validate; resolve the question and re-dispatch the implementer instead.

Self-check, on those same two branches: if your next planned action is anything
other than reading [closure-validation.md](./closure-validation.md) and
dispatching both validators, **STOP** and do that. Firing the dispatch from
memory without opening the contract loses `repo-path`, `extra-scopes`,
`specFile`, `oldForms` and the snapshot diff behind `changedPaths` — and a
subject the detail validator never identifies produces zero checks that read as
a clean result.

---

## Test and PR

After the Implement steps above (or the inline edit of a Light change), read
[steps/pr.md](./steps/pr.md) for the Test and PR phases.
