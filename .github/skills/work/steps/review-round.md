# Review round

Read when the PR exists and the user, or the caller that started this run, asks for
a change for a finding that a review of the PR raised (a reviewer the registry
requested, a person, another review tool). Without that request such a finding
changes nothing. Each requested change is a **review round**; N, its number, is one
more than the highest round number already used, in the spec's `review round N:`
Notes entries or the `review-round-*.md` files in `tmp/work/<item-id>/` (a round
that stopped early has the first but not the second).

## The change

On a Light item, a change that stays Light (a one-line typo, a single-value config)
is edited inline, as the SKILL.md MANDATORY table allows. Every other review round
goes through the implementer:

- A Light item has no spec yet: write it (`shared.md` Implement step 1, without the
  publication: a review round is not a confirmed design) and take
  `snapshot-base.json` (step 2) before the first dispatch.
- Append to the spec's Notes an entry prefixed `review round N:` with the findings
  it fixes, amend the Touch Points, and search `<repo-path>` for every other place
  that states a fact the amendment changes, as before a fix round
  ([closure-gate.md](./closure-gate.md)).
- Take `snapshot-round.json` and dispatch `work-implementer` (`shared.md` Implement
  step 2). Closure validation follows on `complete` or `partial` as after any
  dispatch, also when the round changed only tests: the implementer's return
  triggers it, not the size of the change.
- A review round does not count toward the fix-round cap (closure-gate.md), which
  bounds the loop between the implementer and the validators. A closure finding
  after a review round goes through the gate as usual, and a fix round it leads to
  counts.

## Closing the round

Inline or through the implementer, every round ends the same way:

1. Run the Main-agent test run if the spec names one and, when the spec gives the
   build to the main agent, the build bullet of [pr.md](./pr.md) PR.
2. Commit with the commit rule of pr.md PR and push to the PR branch (no new PR). If
   the push is rejected because the branch gained commits, Surface to user: pulling
   them in would make the next closure diff count them as the implementer's.
3. Answer the round in one PR comment written to
   `tmp/work/<item-id>/review-round-<N>.md`: per finding, what changed or why
   nothing did, plus anything the round accepted rather than fixed (pr.md Required
   info 4). The PR description is not rewritten, so an accepted item that the gate
   or a failed run would list there goes in this comment.
   - For ADO: `node "{toolkit-root}/scripts/ado-rest.mjs" post-comment --org <ado-repo.org> --project <ado-repo.project> --repo-guid <repo-guid> --pr-id <pr-id> --body-file tmp/work/<item-id>/review-round-<N>.md`.
   - For GitHub: `gh pr comment <pr-number> --repo <github-owner>/<github-repo> --body-file tmp/work/<item-id>/review-round-<N>.md`.

   If posting fails, tell the user, with the file's path, and continue: the push
   stands.
