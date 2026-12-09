# PR Review Rules

Quick reference for PR review criteria, code smells, how to read agent instruction changes, and consumer-gated rules.

## PR Metadata Checklist

| Item | Rule | Action if Violated |
| ---- | ---- | ------------------ |
| PR Size | < 200 lines (excluding comments) | Recommend group/face-to-face review |
| PR Title | Clear, concise, describes the change | Request title update |
| PR Type | Feature / Bug Fix / Refactor / Build / Docs / Test / Other | Request type selection |
| Single Responsibility | One PR does one thing | Request PR split |
| Flighting | Required for new features or breaking changes | Remind to add flight |

---

## Code Smell Patterns

> The High / Medium / Low tiers below are INTERNAL axis-1 severity levels. The author-facing Action-Item tag set (Severity + Kind + Confidence, closed set + rendering) lives in [tags.md](tags.md); align to it, do not re-list it here.

### High Severity

| Smell | Description | Detection |
| ----- | ----------- | --------- |
| Duplicate Code | Same logic repeated in multiple places | Text search for similar patterns. **Exception**: KO/React parallel implementations are expected (frameworks cannot share code). Only flag if logic is inconsistent between the two. |
| `any` Type Abuse | TypeScript `any` used without justification | Text search for `: any` |
| Missing Error Handling | try/catch missing for async operations | Check all await/Promise |
| God Component | Component doing too many things | File > 300 lines, many responsibilities |
| Semantic Contract Violation | Shared function's meaning changes, consumers assume old semantics | See [BAP-01](anti-patterns/semantic.md#bap-01-semantic-contract-violation) |
| Parameter Semantic Overload | Same parameter, different caller intents | See [BAP-02](anti-patterns/semantic.md#bap-02-parameter-semantic-overload) |
| Refactoring Regression | Control flow restructured, implicit default branch lost | See [BAP-03](anti-patterns/control-flow.md#bap-03-refactoring-regression) |
| Guard Side-Effect Skip | Early-return guard skips needed side effects | See [BAP-04](anti-patterns/control-flow.md#bap-04-guard-side-effect-skip) |
| Guard State Reachability | Guard fires on a control that becomes visible | See [BAP-05](anti-patterns/control-flow.md#bap-05-guard-state-reachability) |
| Default Parameter Widening | Default value changes restrictive → permissive | See [BAP-08](anti-patterns/semantic.md#bap-08-default-parameter-widening) |
| Cross-Boundary Identifier Consistency | Two sites build or read the same identifier in different forms (sibling builder, encoded vs decoded lookup key) | See [BAP-13](anti-patterns/dataflow.md#bap-13-cross-boundary-identifier-consistency) |

> **Behavioral anti-patterns**: Patterns marked "See BAP-xx" have full detection guides in [anti-patterns/](anti-patterns/index.md).

### Medium Severity

| Smell | Description | Detection |
| ----- | ----------- | --------- |
| Long Function | Function > 50 lines | Line count check |
| Deep Nesting | > 3 levels of nested if/for/while | Visual inspection |
| Magic Numbers | Hardcoded values without constants | Text search for numeric literals |
| Props Drilling | Props passed through many levels | Check component hierarchy |

### Low Severity

| Smell | Description | Detection |
| ----- | ----------- | --------- |
| Unused Imports | Dead imports not cleaned up | Compiler or linter diagnostics for the language (ESLint, `tsc`, Roslyn, pyflakes), else a text search for the name |
| Unused Variables | Variables declared but not used | Same as Unused Imports |
| Commented-out Code | Code left in a comment instead of deleted | Read the `+` lines for statements inside comments |
| Leftover Debug Output | A print or log call added to debug, not as part of the feature (`console.log`, `print`, `Debug.WriteLine`) | Text search the `+` lines; a repo with a logging rule of its own applies that rule instead |
| Stale Comment | A comment, docstring or doc line that the change made untrue | Read the comments next to each changed hunk |
| Inconsistent Naming | A new name that differs from the name its neighbors use for the same thing | Compare with the names in the same file and its peers |
| Restated Rule | Instruction files: the same rule, list or threshold written in a second file instead of a pointer to the first | Text search for a distinctive phrase of the new text; a copy the PR left with the old value is a Bug, not this smell |

---

## Corner Case Categories

### Null/Undefined Handling

```typescript
// Bad
const name = user.profile.name;

// Good
const name = user?.profile?.name ?? 'Unknown';
```

### Array Operations

```typescript
// Bad - may throw on empty array
const first = items[0];
const last = items[items.length - 1];

// Good
const first = items.at(0);
const last = items.at(-1);
if (items.length === 0) { /* handle empty */ }
```

### Async Operations

```typescript
// Bad - race condition, no error handling
useEffect(() => {
  fetchData().then(setData);
}, [id]);

// Good
useEffect(() => {
  let cancelled = false;
  fetchData()
    .then(result => { if (!cancelled) setData(result); })
    .catch(error => { if (!cancelled) setError(error); });
  return () => { cancelled = true; };
}, [id]);
```

### Boundary Conditions

- Min/max values
- First/last item in list
- Single item list
- Empty input
- Very long input

### Parameter Interaction

See [BAP-04](anti-patterns/control-flow.md#bap-04-guard-side-effect-skip) and [BAP-05](anti-patterns/control-flow.md#bap-05-guard-state-reachability) for full detection guides.

Quick rule: For each early-return guard, list EVERY side effect it skips. Then check ALL reachable UI states (not just init) where the guard fires on a visible control.

---

## Instruction Changes

Some PRs change agent instructions instead of code, or next to it: skills (`SKILL.md` and the step, rule and reference files it loads), agent files (`*.agent.md`), prompt files (`*.prompt.md`), instruction files (`*.instructions.md`, `*copilot-instructions*.md`, `AGENTS.md`), and the fragments a build writes into them. The main agent tests the same set by file path when it picks the anti-pattern groups. These files are the product, not docs: an agent executes them. Review them with the same tasks, reading the code terms this way:

| Term in your task | For an instruction file |
| ----------------- | ----------------------- |
| Changed function and its contract | A step, section or rule whose text changed. Its contract is what it tells the agent to read, write, post or run, and the output it promises to the next step. |
| Execution path | One run of the agent through the text: its entry (a slash command, a dispatch prompt), each step in order, and each branch (`IF`, a mode or flag, a provider, a skip condition) to its stop or output. At each step, ask which files the agent has loaded and which values it holds. A path is broken when a step needs a value or file that nothing before it supplied, two loaded files give opposite orders for the same moment, a branch has no instruction for one of its cases, or a step cannot be reached. |
| Input domain and corner cases | The values a step can get: each legal form of a registry or config value, an absent value or `TODO`, each mode flag and provider, unattended and interactive runs, Windows and POSIX paths, a first run and a rerun over an earlier run's output. |
| Caller | Every place that loads, names or fills the changed text: a link or "read X" line, the dispatch prompt that supplies its inputs, a build include line, a step that parses its output (a summary line, a heading, a field), and the script it runs (flags, exit codes, output fields). Find them with a text search for the file name, heading, placeholder, field or flag. A rename or removal breaks every caller the PR did not update. The callees are the files and scripts the changed text loads or runs. |
| Impact depth | A change to what a step does: Core Logic. A change to a value, file, heading or output format that another step, agent or script reads: API Contract. Wording only: Config. |
| Test | An automated check that reads the text or its built output (a build or lint test, a test of the script a step runs), or the run the PR description names (a dry run, a dogfood review). Prose has no unit test: instead of a missing-test finding, name the run that would exercise the changed path. A changed script contract (flag, output field, exit code) with no test is a `Test` finding. |
| Peer and similar code | A file of the same kind doing the same job (the sibling step, agent, provider or skill), and the shared mechanism that already carries the text or the glue (a fragment, a shared reference file, a helper script). Duplicated text is the Restated Rule smell. |
| Standard workflow | The default run of the tool: its documented command with no optional flags, on the provider the repo uses. A defect on that run has a standard-workflow repro, so it is Medium or higher. |

---

## Consumer-Specific Rules (gated)

Apply the rules in this section ONLY when the reviewed repo declares them. For an arbitrary repo, generic style/host rules come from the consumer's `coding-standards` files (registry list, or `.github/pr-review.json` in derive mode) — NOT from here. Language-specific anti-patterns come from the matching [`anti-patterns/lang/<language>.md`](anti-patterns/index.md#language-packs) pack.

### AVD Portal (registry id `avd-portal`) — skip for other repos

| Rule | Description | Action |
| ---- | ----------- | ------ |
| No console.log | Use project logging mechanisms | Remove or replace |
| No hardcoded strings | Use resource files (ClientResources.resx or *.resjson) | Move to resources |
| Accessibility | aria-label on interactive elements | Add if missing |
| Import Order | Don't change existing import order (MerlinBot enforces) | Revert changes |

### KO / React framework boundaries

Moved to the TypeScript/React language pack — see [anti-patterns/lang/typescript-react.md](anti-patterns/lang/typescript-react.md) (TSR-01 cross-framework file sharing, TSR-02 React UT gap, TSR-03 parallel KO/React divergence). That pack loads automatically when the diff is detected as TypeScript/React, so these apply to any KO+React repo — not just the AVD Portal.

---

## Review Checklist (Before Approving)

```markdown
- [ ] PR size appropriate (< 200 lines or group review scheduled)
- [ ] No high-severity code smells
- [ ] All corner cases addressed or acknowledged
- [ ] Error handling present for async operations
- [ ] Tests added/updated if applicable (for instruction files, the run that exercises the change is named)
- [ ] The repo's own rules: its coding-standards files, and the Consumer-Specific Rules above only for a repo they name
```

---

## Review Decision & Action Items

See [decision.md](decision.md) -- Decision Guide, Verdict Escalation Rule, and Action Items Construction gates (G1-G4). Loaded by the main agent in workflow Step 8.
