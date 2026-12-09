# Test and PR

Read after the Implement steps of `shared.md` (or the inline edit of a Light change), for
both Feature and Bug workflows.

## Test

The implementer's returned `Suggested Manual Test Cases` is what the user runs
locally. The main agent relays it. **Required coverage**: happy paths +
user-impacting error scenarios + edge cases identified in design phase.

The spec's **Main-agent test run** proves the tree you commit, so run it after the
last implementer round, once closure validation leaves no fix round to start. A
fix round after a run makes that run stale, however small its change, and so does a
review round (Review findings after the PR, below): run it again before you commit.
If it fails, STOP and Surface to user with the failing tests and the runner's summary. A re-dispatch the user asks for to fix it is a fix round
(`closure-gate.md`, Fix rounds are bounded). A failure the user accepts (for
example, one that also fails on the target branch) stands as the last run of that
tree, and the PR description lists it. When the user authorized the run to continue
without questions, treat the failure as a finding the user asked to fix: a fix round
while the cap allows, then accept it and list it, as the cap's unattended default does.

---

## PR

After the user acknowledges the implementation summary (when the user authorized the
run to continue without questions, present the summary and go on):

- IF the spec names a **Main-agent test run** and its last run on the tree you are
  about to stage neither passed nor was accepted, run it now (Test above).
- IF the spec gives the build to the main agent, run it now, before staging, with
  no subagent running, and only when nothing else uses that runtime (no other
  session or chat reads `{toolkit-root}`). When something does, or you cannot tell,
  run its check mode instead, `node scripts/build.mjs --check` from the registry
  `path`: it builds into a temporary directory, validates the result and removes it,
  leaving `{toolkit-root}` as it was. Then tell the user the runtime still holds the
  old build. A failure (non-zero exit) of either is handled like a failed test run
  (Test above), with the first 30 lines of its output.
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
3. Recording URL, only when the registry's `pr-template` or the registry entry itself
   asks for one, under the conditions it states (for example a minimum PR size): ask
   the user for it. When the user authorized the run to continue without questions,
   write in the description that the recording is still missing
4. Closure findings and main-agent test or build failures that were accepted rather
   than fixed (closure-gate.md fix-round cap, Test above)

---

## Review findings after the PR

The work is done once the PR exists. A finding that a review of the PR raises later
(a reviewer the registry requested, a person, another review tool) leads to a change
only when the user, or the caller that started this run, asks for one. Each such
change is a **review round**. On a Light item, a change that stays Light (a one-line
typo, a single-value config) is edited inline, as the SKILL.md MANDATORY table
allows. Every other review round goes through the implementer:

- A Light item has no spec yet: write it (`shared.md` Implement step 1) and take
  `snapshot-base.json` (step 2) before the first dispatch.
- Append to the spec's Notes an entry prefixed `review round N:` with the findings
  it fixes, amend the Touch Points, and search `<repo-path>` for every other place
  that states a fact the amendment changes, as before a fix round.
- Take `snapshot-round.json` and dispatch `work-implementer` (`shared.md` Implement
  step 2). Closure validation follows on `complete` or `partial` as after any
  dispatch, also when the round changed only tests: the implementer's return
  triggers it, not the size of the change.
- A review round does not count toward the fix-round cap (`closure-gate.md`), which
  bounds the loop between the implementer and the validators. A closure finding
  after a review round goes through the gate as usual, and a fix round it leads to
  counts.

Then run the Main-agent test run if the spec names one and, when the spec gives the
build to the main agent, the build bullet of PR above; commit with the commit rule
above and push to the PR branch (no new PR). If the push is rejected because the
branch gained commits, Surface to user: pulling them in would make the next closure
diff count them as the implementer's. Answer the round in one PR comment written to
`tmp/work/<item-id>/review-round-<N>.md`: per finding, what changed or why nothing
did, plus anything the round accepted rather than fixed (Required info 4 above),
since the PR description is not rewritten.

- For ADO: `node "{toolkit-root}/scripts/ado-rest.mjs" post-comment --org <ado-repo.org> --project <ado-repo.project> --repo-guid <repo-guid> --pr-id <pr-id> --body-file tmp/work/<item-id>/review-round-<N>.md`.
- For GitHub: `gh pr comment <pr-number> --repo <github-owner>/<github-repo> --body-file tmp/work/<item-id>/review-round-<N>.md`.
