# Design Review -- Index

Loaded by `pr-design-reviewer` (always) and by `pr-finding-validator` (for a `Design` finding). The checks themselves are in [catalog.md](catalog.md).

The question is not "does the code do what the PR says" (the other reviewers own that) but "is this the right way to do it in this repo".

## Principles

1. **The repo is the yardstick.** Judge against the repo's established peers, its declared conventions and the axes it already varies on. Never against personal taste, other repos, or "best practice" with no anchor in this repo.
2. **Form your own view first.** Sketch how the repo's conventions would solve the intent before studying the PR's solution. Grading the author's own list of alternatives is anchoring, not review.
3. **Both directions count.** Under-design (reimplementing an existing mechanism, a copy per case, hard-coded branching) and over-design (an abstraction with one user, an option nobody sets, a framework for one case) are both findings.
4. **Extension needs evidence.** An axis counts only when the repo shows it: two or more sibling implementations, registry entries or switch arms, or a next case named by the intent or a linked issue. Without that, added generality is the smell, not its absence.
5. **The first copy is the cheapest to stop.** A pattern that lands gets copied. Every finding states whether to fix it in this PR or in a follow-up, and why.
6. **A divergence is not a defect by itself.** The PR may be better than the sketch, or a deliberate move to a newer pattern the repo is adopting. Say so when it is.

## Evidence rule

A finding needs all three parts. A candidate missing one goes to "Considered, Not Raised" in the section file, never to the findings list.

| Part | Required | Not accepted |
| ---- | -------- | ------------ |
| Anchor | `file#line` of the existing peer, mechanism or documented rule the PR diverges from; for an extension claim, the sibling cases | memory, "most repos do", framework folklore |
| Cost | concrete: the files the next case must edit, the setup each new test repeats, two mechanisms for one job, the rule broken | "less maintainable", "cleaner", "more idiomatic" |
| Alternative and timing | the shape of the alternative, why it fits this case (signature, layer, runtime), and fix in this PR or follow-up | "consider refactoring" |

## Severity

Every design finding carries Kind `Design`.

| Severity | When |
| -------- | ---- |
| High | Contradicts a documented convention or architecture rule; adds a second mechanism for a job an existing one already does (two sources of truth that will drift), including a parallel test infrastructure and a case added beside an existing registry instead of in it; fixes at a layer that leaves the defect open for other callers; introduces a dependency cycle or an inverted layer dependency. A validated High without `needs-confirm` forces Request Changes. |
| Medium | Diverges from a dominant peer convention with a recurring cost (hand-built mocks where the repo has fixtures; an evidenced axis that now needs edits in several places); an abstraction with one user that has a concrete cost. |
| Low | A divergence with a small, one-off cost. |
| Nit | Do not emit. A preference with no cost goes to "Considered, Not Raised". |

**Dominance**: a peer convention is dominant when most peers follow it; state the count ("7 of 9 test files use the shared client factory"). A split repo has no convention to enforce: Low at most.

## Convention sources

1. The **Design docs** paths in the dispatch prompt (the `design-docs` field of the registry entry or `.github/pr-review.json`), read as given: a document the reviewed repo tracks arrives as its PR-head copy in the worktree, and a document outside that repo, or one it does not track, as a workspace path.
2. With `none registered`: search the worktree for these fixed locations, case-insensitive, and use the ones that exist:
   - `ARCHITECTURE.md`, `docs/ARCHITECTURE.md`, `docs/architecture/**/*.md`, `docs/design/**/*.md`
   - `docs/adr/**/*.md`, `docs/decisions/**/*.md`, `adr/**/*.md`
   - `CONTRIBUTING.md`, `.github/CONTRIBUTING.md`, `docs/CONTRIBUTING.md`
   - `AGENTS.md`, `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`
   - `TESTING.md`, `docs/testing*.md`, `test/README.md`, `tests/README.md`

Read the headings first and then only the parts that bear on the change. A PR that edits one of these documents changes the yardstick: judge against the document as the PR leaves it, and raise a finding when the PR description does not mention the convention change.

## Adding a check

Add an entry to [catalog.md](catalog.md) with the fields every entry has: ID (next free `DSN-NN`), Applies when, Signals, Evidence, Not a finding when, Severity, Prior art. Prior art names the review miss that motivated the check, in generic terms. When `catalog.md` passes about 150 lines, split it into group files under this directory and list them here.
