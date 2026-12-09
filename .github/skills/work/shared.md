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
depth through `work-implementer` with the steps below.

### 1. Write spec to `tmp/work/<item-id>/spec.md`

`tmp/work/` self-ignores (see SKILL.md Working dir); create `tmp/work/.gitignore`
first if it is missing. The spec is a working file: `work-implementer` and the
closure validators read it, a `blocked` resolution updates it, and each fix round
after closure validation is recorded in Notes. Say in it who does what the
implementer does not (for example, the main agent runs the full test suite, or the
build of a self-hosting entry, see below): the validators judge the implementer
against the spec.

Template (~25 lines):

```markdown
# Implementation Spec — Item <id>: <title>

## Context
- Intent: <one paragraph>
- Repo path: <from registry>
- Coding standards: <ordered list of resolved paths, see below>
- Feature-gating file: <path or N/A>
- Build command: <from registry>; run by: implementer | main agent (self-hosting entry)

## Feature Gate (if applicable)
- Feature name: <FeatureName>
- Flight: <Portal_Xxx> | Gate: <gateName> | Lifecycle item: <id>
- Scenario: new | reuse | retire

## Touch Points
| # | File | Change | Old form replaced | Constraints / Reuse |
| - | ---- | ------ | ----------------- | ------------------- |
| 1 | `<path>` | <concrete change> | `<old name / path / version literal>` -> `<new>`, or `-` | use existing X at `<file#line>`; do NOT duplicate Y |

## Boundary Literals (DAP-08, only if external-contract literals appear)
| Literal | Source citation (telemetry / sibling-handler / service-source / user-pasted) |
| ------- | -------------------------------------------------------------------------- |

## Test Requirements
- UT: required at `<test path>` | not required (`<framework reason>`)
- Main-agent test run: <command, for example the full suite> | none
- Manual cases (for user):
  | Case | Steps | Expected |

## Notes
<anything implementer needs to know>
```

Fill **Old form replaced** while writing the spec, not later. It is the source of
the `oldForms` input that [closure-validation.md](./closure-validation.md) needs,
and at spec time the old-to-new pair is the substance of what you are describing.
Reconstructed from memory at dispatch time it gets forgotten, and a rename nobody
names is a rename the detail validator never checks.

Fill **Coding standards** with paths: resolve the registry `coding-standards` list as
[coding-standards SKILL.md](../coding-standards/SKILL.md#resolution) says; with no
list (or `TODO`), or when resolution leaves nothing, use that file's default list, by
the extensions of the Touch Points files. Never leave it empty: the implementer and
the detail validator read only these paths, each as given.

**Self-hosting entry.** When `{toolkit-root}` is the `build` directory directly
under the registry `path` (both resolved from the workspace root; for example
`path` `.copilot-toolkit` with `{toolkit-root}` `.copilot-toolkit/build`), the
registry build replaces the runtime this session and its subagents run from. Give
the build to the main agent in the spec (`run by: main agent`); the main agent
runs it at the PR step. Otherwise the implementer runs it.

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
follow it; it owns the dispatch inputs, which section files to read, the
auto-bounce / surface-to-user gate, and the bound on fix rounds. The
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

## Test

The implementer's returned `Suggested Manual Test Cases` is what the user runs
locally. The main agent relays it. **Required coverage**: happy paths +
user-impacting error scenarios + edge cases identified in design phase.

The spec's **Main-agent test run** proves the tree you commit, so run it after the
last implementer round, once closure validation leaves no fix round to start. A
fix round after a run makes that run stale, however small its change: run it again
before the PR step. If it fails, STOP and Surface to user with the failing tests and
the runner's summary. A re-dispatch the user asks for to fix it is a fix round
([closure-validation.md](./closure-validation.md)). A failure the user accepts (for
example, one that also fails on the target branch) stands as the last run of that
tree, and the PR description lists it. When the user authorized the run to continue
without questions, treat the failure as a finding the user asked to fix: a fix round
while the cap allows, then accept it and list it, as the cap's unattended default does.

---

## PR

After user acknowledges the implementation summary:

- IF the spec names a **Main-agent test run** and its last run on the tree you are
  about to stage neither passed nor was accepted, run it now (Test above).
- IF the spec gives the build to the main agent, run it now, before staging, with
  no subagent running, and only when nothing else uses that runtime (no other
  session or chat reads `{toolkit-root}`). When you cannot tell, ask the user. When
  something does, do not run it: tell the user the runtime still holds the old
  build. If the build fails (non-zero exit), STOP and Surface to user with the
  first 30 lines.
- Generate commit message: when the registry entry states a commit convention (a
  field or prose, for example `<tool>: <imperative>`), the subject follows it;
  otherwise `<type>: <description>` with type feat, fix, refactor, docs, test or
  chore. Append `<provider.commitMessageSuffix(itemId)>` either way: ADO provider
  yields `(WI-12345)`; GitHub provider yields `(#42)`.
- PR title (`<title>` below): when the registry entry states a PR title convention
  (a field or prose), follow it; otherwise use the commit subject, suffix included,
  since a squash merge can take the title as its commit subject.
- Stage + commit + push from the main agent (implementer left a clean diff).
- Create PR (write the description to `tmp/work/<item-id>/pr-description.md` first)
  - For ADO: `node "{toolkit-root}/scripts/ado-rest.mjs" create-pr --org <ado-repo.org> --project <ado-repo.project> --repo-guid <repo-guid> --source <feature-branch> --target <branch> --title="<title>" --body-file tmp/work/<item-id>/pr-description.md` prints `{ id, url }`. Keep the `=` in `--title=`: the script rejects a separate value that starts with `-`. Use `repo-guid` from the registry (not the repo name) and `branch` as the target. ADO caps the description at 4000 characters; the script refuses a longer file rather than truncating it.
  - For GitHub: `gh pr create --repo <github-owner>/<github-repo> --base <branch> --head <feature-branch> --title "<title>" --body-file tmp/work/<item-id>/pr-description.md`; PR body includes `provider.prDescriptionLink(itemId)` (e.g. `Closes #42` for auto-close).
- **Tracked-item linking**: call provider `linkPR(itemId, prUrl)`. The ADO provider adds an artifact link when the repo and the item share an org, and otherwise falls back to manual cross-paste. GitHub provider relies on the `Closes #<id>` line already in the PR body — no extra call.
- **Review request**: when the registry entry names reviewers (a `reviewers` field, or prose such as "request a Copilot review"), request them once the PR exists, on the PR's host:
  - For ADO: `ado-rest.mjs` has no reviewer operation (ADO adds a reviewer by identity id, and finding that id needs an identity lookup the toolkit does not run). Name the reviewers in your report and ask the user to add them on the PR page (the `url` that `create-pr` printed). ADO adds the reviewers a branch policy requires by itself.
  - For GitHub: `gh pr edit <pr-number> --repo <github-owner>/<github-repo> --add-reviewer "<reviewer>[,<reviewer>...]"`, where a reviewer is a login, an `<org>/<team>` slug, or `@copilot` for a Copilot code review. Keep the quotes: PowerShell reads an unquoted `@copilot` as splatting a variable. A Copilot request does not show in the REST `requested_reviewers` list; the PR timeline shows it.

  If a request fails, tell the user which reviewers are still missing and continue: the PR stands.
- **PR Description**:
  - IF registry has `pr-template`: read template, copy verbatim, fill placeholders
  - IF no `pr-template`: write a clear description with summary, changes, test info

**Required info** (if applicable):

1. Tracked-item link (provider `prDescriptionLink(itemId)`)
2. Feature gating info (if repo has `feature-gating`)
3. If PR size >= 200 lines: Recording URL (ask user)
4. Closure findings and main-agent test failures that were accepted rather than
   fixed (closure-validation.md fix-round cap, Test above)
