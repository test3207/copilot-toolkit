# Design Review -- Checks

Loaded by `pr-design-reviewer` at its Task 3. Principles, the evidence rule, severity and the convention sources are in [index.md](index.md); every check below assumes them.

Run each check whose "Applies when" matches the diff. The list is open: a divergence from the reference sketch that no check names is still a candidate, judged by the same evidence rule.

| ID | Check | Applies when |
| -- | ----- | ------------ |
| DSN-01 | Reinvented mechanism | The diff adds a helper, wrapper, parser, retry / cache / validation logic, or a class that does a generic job |
| DSN-02 | Peer convention divergence | The diff adds an artifact of a kind the repo already has |
| DSN-03 | Test infrastructure bypass | The diff adds or changes tests |
| DSN-04 | Abstraction level mismatch | The diff adds branching per variant, copies a block per case, or adds an interface / option / extension point |
| DSN-05 | Extension axis cost | The diff adds a case along an axis the repo already varies on |
| DSN-06 | Responsibility placement and dependency direction | The diff adds logic or imports across modules or layers |
| DSN-07 | Fix at the wrong layer | The PR fixes a bug or a reported behavior |
| DSN-08 | Direction and migration consistency | The diff uses an API or pattern the repo has a newer replacement for, or introduces a new convention |
| DSN-09 | Change shape | The diff mixes kinds of change, or reaches beyond the stated intent |

## DSN-01: Reinvented mechanism

- **Signals**: a new function whose job an existing helper, a framework or standard-library feature, a dependency already in the manifest, or an existing seam (interface, strategy registry, plugin point, config option) already does. A sibling named `*V2`, `*New` or `*With<X>` next to an interface or registry that could carry the change.
- **Evidence**: the existing mechanism's `file#line`, and that it covers this case (read its signature and callers).
- **Not a finding when**: the existing mechanism cannot carry the case (incompatible signature, a runtime or module boundary it cannot cross) and the PR or a code comment says so. Code that duplicates other code line for line is `pr-quality-checker`'s clone check, not this one; this check is about a mechanism that does the job with different code.
- **Severity**: High when the new and the existing mechanism will both stay in use for the same job; Medium otherwise.
- **Prior art**: reviews graded the author's "no existing utility found" claim instead of searching for the seam the repo already had.

## DSN-02: Peer convention divergence

- **Signals**: the new artifact differs from its nearest peers in location, naming, registration (DI container, route table, command table, plugin list), error handling, logging, configuration access, resource strings or file structure.
- **Evidence**: the peers and the count that follow the pattern; or the documented rule.
- **Not a finding when**: peers are split; or the PR follows a newer pattern that recent peers or the docs show the repo adopting (then check DSN-08 for the old one instead).
- **Severity**: High when a documented rule is broken; Medium when a dominant convention is broken with a recurring cost; Low otherwise.
- **Prior art**: a fix added deterministic multi-step glue as prose instructions in a repo whose documented rule puts such glue in scripts; the review noted the script alternative in its local analysis and the comment dropped it.

## DSN-03: Test infrastructure bypass

- **Signals**: each test builds its own mocks, stubs, fakes, fixtures or test data where the repo (shared fixtures, factories, builders, a test-helpers module, fixture files) or the test framework (built-in mock modules, fixture or setup hooks, parametrized cases, snapshot support) already provides them; setup copied across cases instead of the setup hooks peers use; a second test runner or assertion library next to the existing one; a test at a different level than peers use for the same kind of code (end-to-end for pure logic, everything mocked for integration behavior); production code changed only to make a test possible (a test-only flag or export) where peers use a seam.
- **Evidence**: the shared helper or framework feature, and the peer tests that use it.
- **Not a finding when**: the shared helper cannot express the case (say why), or the repo has no shared test infrastructure and fewer than three tests repeat the setup.
- **Severity**: High when the PR adds a parallel test infrastructure; Medium for per-test setup that repeats a shared helper's job.

## DSN-04: Abstraction level mismatch

- **Signals, too little**: several branches, cases or components that differ only in data (a table, a registry or a parameter would hold the difference); a block copied per variant; the same error shaping, argument handling or setup repeated at every call site of a shared operation.
- **Signals, too much**: an interface with one implementation and no evidenced second; an option, flag or extension point that no caller sets to a non-default value; a generic framework built for one use.
- **Evidence**: the count of variants or repeated blocks (too little), or the absence of a second user (too much).
- **Not a finding when**: two variants with no evidence of a third (too little); the abstraction is required by a framework or a test seam the repo uses elsewhere (too much).
- **Severity**: Medium when the repetition already spans three or more sites, or the unused generality costs readers on every change; Low otherwise.
- **Prior art**: a shared argument parser landed while every caller kept its own copy of the same catch block; the local analysis named the centralizing option and the comment reduced it to a style nit.

## DSN-05: Extension axis cost

- **Signals**: adding this case needed edits in several scattered places (switches, if-chains, lists, string unions) when the repo has, or this PR could add, one registry or table; the PR adds the Nth case as another switch arm in several files.
- **Evidence**: the places touched for this case, the sibling cases (the axis evidence of index.md principle 4), and the registry that exists or the minimal one that would hold the cases.
- **Not a finding when**: this is the first or second case and nothing names a next one.
- **Severity**: High when a registry exists and the PR bypasses it; Medium when the axis is evidenced and the next case would again need the same scattered edits.

## DSN-06: Responsibility placement and dependency direction

- **Signals**: logic placed in a layer the repo's layering gives to another (UI computing domain data, a handler doing persistence, a script embedding a rule a module owns); a lower layer importing an upper one; a new import cycle; one feature spread across unrelated directories; a module reaching into another's internals instead of its public surface.
- **Evidence**: the documented layering rule or the placement of the peers; the import line.
- **Not a finding when**: the repo has no layering in that area and the peers are mixed.
- **Severity**: High for a cycle or an inverted dependency; Medium for misplaced logic.

## DSN-07: Fix at the wrong layer

- **Signals, too narrow**: the fix lands where the symptom showed (a message, a UI, one caller, a guard at one call site) while the source that produces the bad value serves other callers too.
- **Signals, too broad**: a blanket change (a global timeout, a default, a shared limit) for a cause local to one case.
- **Evidence**: the other callers or consumers of the source still exposed (too narrow); the cases the blanket change alters that never had the problem (too broad).
- **Severity**: High when another caller is shown to be still exposed; Medium otherwise.
- **Prior art**: a fix raised the time limit of every probe for a latency only one probe had, and broke the old relation between the per-probe limit and the total budget.

## DSN-08: Direction and migration consistency

- **Signals**: a new use of an API or pattern the repo marks deprecated or is moving away from (deprecation comments, docs, a newer peer set); a migration left half done so two ways coexist without a note; a new convention introduced without updating the docs that state the old one.
- **Evidence**: the deprecation marker, the doc, or the newer peers.
- **Severity**: High when a documented rule names the replacement; Medium otherwise.

## DSN-09: Change shape

- **Signals**: a refactor, move or rename mixed with a behavior change, so the behavior change hides in the noise; changes outside the stated intent with no reason given.
- **Evidence**: the hunks of each kind, and the intent.
- **Not a finding when**: the refactor is the minimal precondition for the change and the PR description says so.
- **Severity**: Medium when the mix hides a behavior change from review; Low otherwise.
