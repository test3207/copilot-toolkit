# Closure Gate

Read this when both closure validators have returned (`closure-validation.md`
dispatched them). It says which section files to read, how to act on each finding,
and how many fix rounds an item may take. `{outputDir}` and `{repo-path}` below are
the inputs of those names both validators were given. Every re-run of the
validators, after a fix round or with a corrected input, goes through
`closure-validation.md` again: snapshot diff first, then its Inputs table.

## Reading the results

Always read `{outputDir}/51-detail.md`. Read `{outputDir}/50-direction.md` when
its compact summary reports `Findings` > 0.

The compact summaries carry counts only — they cannot tell you which finding to
act on. Applying the gate per finding requires that finding's `confidence`,
`impact`, and one-line description, and none of those are in the summary.

## The gate, per finding

- **Auto-bounce**: finding has `confidence=high AND impact=low` AND its verdict is
  not `unverifiable`. Re-dispatch `work-implementer` with the finding appended to
  the spec's Notes section, as a fix round (see below). Two exclusions, and both
  answer the same question — is the implementer the party who can act on this:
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
    wastes a fix round on a party who cannot act on it.
- **Surface to user** (stop): every other combination. Present the implementer
  summary AND the validator findings (counts per severity per validator + brief
  one-line description per finding, with paths to the full section files at
  `{outputDir}/50-direction.md` and `{outputDir}/51-detail.md`). Wait for the
  user's response before doing anything else. An answer that asks for a change to
  the code or the spec is carried out as a fix round (see below). An answer that
  only supplies a validator input (`oldForms`, `extra-scopes`, a clarified
  `request` scope) re-runs the validators with it; that is not a fix round.

## Fix rounds are bounded

A **fix round** is a re-dispatch of `work-implementer` that answers closure
findings: an auto-bounce, or a surfaced finding the user answered by asking for a
change to the code or the spec. A failed main-agent test run ([pr.md](./pr.md)
Test) that the user asks to fix counts as a surfaced finding here. A `blocked`
re-dispatch is not one (nothing was validated), nor is re-running the validators
with a corrected input, nor a review round, which answers a review of the PR after
it exists ([review-round.md](./review-round.md)). Closure
validation re-runs after every fix round and reads everything changed since the
handoff, so it can raise something new each time (an earlier round's miss, or a gap
in the amended spec), and without a cap the implementer and the validators loop.
One cap covers both kinds:

- Record each fix round where it survives: append to the spec's Notes an entry
  prefixed `fix round N (auto-bounce):` or `fix round N (user decision):`, with the
  finding and what the round changes. The section files are fixed-path and each
  round overwrites the last, so they cannot carry this history, and conversation
  state is exactly what a long loop loses.
- Before any fix round, count the `fix round N` entries in Notes (an older spec may
  say `auto-bounce round N:`; count those too, but not `review round N:` entries).
  That count, not your memory of this session, is the authority. At most **2** fix
  rounds per work item, both kinds together. When findings remain after the 2nd, do
  not start a 3rd: Surface to user with the remaining findings and three choices: one
  more round, accept them and list them in the PR description (in a review round,
  in the round's comment), or stop. A round the user asks for then is recorded like
  any other, and the same choice comes back after it. If the user authorized the run
  to continue without questions, take "accept and list them": the PR review is where
  a person reads them.
- Never auto-bounce the same finding twice. If a `fix round N` (or `auto-bounce
  round N:`) Notes entry already records substantially the same finding, it is no
  longer auto-bounceable — Surface to user with both the Notes entry and the new
  report. A `review round N:` entry does not count here: it records PR review
  findings, not a closure finding the implementer was already sent back for.
- Before a fix round that amends the spec, search `{repo-path}` for every other
  place that states the fact the amendment changes, and give each one a Touch
  Point. An amendment that fixes one copy leaves the next round a finding about
  the other.
