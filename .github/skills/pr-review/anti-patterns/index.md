# Behavioral Anti-Patterns Catalog

Subtle patterns that look correct at a glance but break under specific conditions. Split into **core groups** (by detection concern, language-agnostic) and **language packs** (under [`lang/`](lang/), loaded by detected language). Subagents load only the groups relevant to the diff.

## Global Detection Rules

> `**Severity**:` and `Bug (potential/confirmed)` used across these anti-pattern files are INTERNAL axis-1 (severity) and axis-2 (Kind=Bug) vocabularies; how they collapse into the author-facing Action-Item tag is defined in [../tags.md](../tags.md).

These rules apply to ALL behavioral anti-pattern checks:

1. **Simplest repro first**: Start from the initial/default state. Ask "Does this break on the very first render?" before analyzing state transitions.
2. **Severity floor**: If the simplest repro is a standard user workflow (not an edge case), severity MUST be Medium or higher, regardless of mitigating factors.
3. **Always flag, never assume intent**: Even if a behavioral change appears intentional, always classify as Bug (potential) and present the most dangerous concrete example. The reviewer cannot know if the author considered all consumers. Let the author confirm correctness.
4. **Concrete example rule**: Construct the simplest possible repro -- not the most complex edge case. If a normal user flow triggers it, that IS the example.
5. **Dead code implies lost functionality**: When dead code is found (code that can never execute), always ask: "What function was this code supposed to serve? Is anything else providing it?" If nothing provides it, escalate to Bug (potential).
6. **Dataflow value consistency**: When a PR changes *how a value is constructed or encoded*, or adds a new producer or consumer of an existing one, and that value **leaves the current function boundary** (written to config, serialized, passed to an external API, used as an access scope or a datastore / query / cache key, or, in agent instructions, handed from one step, agent or script to the next), identify every site that **produces or consumes** the same logical value and confirm the construction/parse conventions on both ends still match. This upgrades the upstream/downstream partner check from *connectivity* (does the relationship exist) to *value consistency* (do both ends agree on the value). Covers identifier mismatch (see BAP-13), serialization asymmetry, and unit drift. Out of scope (until a real case drives them): state-machine / ordering invariants with no single value-construction site.

## Quick Index

| ID | Pattern | Severity | Trigger | Group |
| ---- | ------- | -------- | ------- | ----- |
| BAP-01 | Semantic Contract Violation | High | Shared function's meaning changes; new field added to a serialized resource model | [semantic](semantic.md) |
| BAP-02 | Parameter Semantic Overload | High | Same parameter, different caller intents | [semantic](semantic.md) |
| BAP-03 | Refactoring Regression | High | Control flow restructured | [control-flow](control-flow.md) |
| BAP-04 | Guard Side-Effect Skip | High | Early-return guard added/modified | [control-flow](control-flow.md) |
| BAP-05 | Guard State Reachability | High | Guard fires on parameter independent from `visible` | [control-flow](control-flow.md) |
| BAP-06 | Observable Dependency Blind Spot | Medium | Observable read inside conditional branch | [ts-react](lang/typescript-react.md) |
| BAP-07 | Async Callback on Disposed Component | Medium | Async op added in a component | [async-types](async-types.md) |
| BAP-08 | Default Parameter Widening | High | Default value changes restrictive to permissive | [semantic](semantic.md) |
| BAP-09 | Enum/Union Exhaustiveness Gap | Medium | New enum value or union member added | [async-types](async-types.md) |
| BAP-10 | Subscription Setup Order Dependency | Medium | Subscription/handler registration reordered | [ts-react](lang/typescript-react.md) |
| BAP-11 | Computed Side-Effect Timing Shift | Medium | `ko.computed` to `ko.pureComputed` migration | [ts-react](lang/typescript-react.md) |
| BAP-12 | Dead Mechanism Substitution | High | Multiple params changed on shared component call site | [control-flow](control-flow.md) |
| BAP-13 | Cross-Boundary Identifier Consistency | High | Identifier/name/key/path/scope that crosses a boundary (incl. a datastore key) is built differently, or gains a new producer or consumer | [dataflow](dataflow.md) |
| TSR-01 | Cross-Framework File Sharing | High | Import across a KO↔React boundary | [ts-react](lang/typescript-react.md) |
| TSR-02 | React Unit-Test Gap (KO exempt) | Medium | New/changed React code without tests | [ts-react](lang/typescript-react.md) |
| TSR-03 | Parallel KO/React Divergence | Medium | One side of a dual KO/React feature changed | [ts-react](lang/typescript-react.md) |

## Group Files

**Core groups** (language-agnostic, concern-based — available for every repo):

| Group | File | Patterns | Primary consumer |
| ----- | ---- | -------- | ---------------- |
| Semantic & Shared | [semantic.md](semantic.md) | BAP-01, 02, 08 | pr-impact-analyzer |
| Dataflow & Identifiers | [dataflow.md](dataflow.md) | BAP-13 | both |
| Control Flow & Guards | [control-flow.md](control-flow.md) | BAP-03, 04, 05, 12 | pr-logic-reviewer |
| Async & Type Safety | [async-types.md](async-types.md) | BAP-07, 09 | both |

**Language packs** (under [`lang/`](lang/), loaded only when that language is detected in the diff):

| Pack | File | Patterns | Detected when |
| ---- | ---- | -------- | ------------- |
| TypeScript / React | [lang/typescript-react.md](lang/typescript-react.md) | BAP-06, 10, 11, TSR-01, 02, 03 | diff has `.ts` / `.tsx` / `.js` / `.jsx` / `.mjs` / `.cjs` files |

> No C#/Python language packs ship yet — add `lang/csharp.md` / `lang/python.md` when the first repo needs them (mirror this file's pattern template). Until then, those languages get core groups only (a clean no-op, not an error).

## Language Packs

The core groups above are language-agnostic and apply to any repo. Language-specific patterns live under `lang/<language>.md` and load **in addition** to the core groups when the diff is detected as that language. Detection is by changed-file extension (see [steps/analyze.md](../steps/analyze.md) Step 6):

| Detected extension(s) | Language pack |
| --------------------- | ------------- |
| `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` | `lang/typescript-react.md` |
| `.cs` | `lang/csharp.md` (not shipped yet — no-op) |
| `.py` | `lang/python.md` (not shipped yet — no-op) |

**Resolution precedence** (an explicit `anti-pattern-allowlist` wins over detection) is defined with the loading triggers in [steps/analyze.md](../steps/analyze.md) Step 6.

## Conditional Loading (Step 6)

The main agent decides which group files the analysis subagents read (one list for all of them), from the diff's triggers and detected language. The trigger list lives only in [steps/analyze.md](../steps/analyze.md) Step 6.

## Adding New Patterns

1. Pick the right group file (or create a new one if no group fits and it would have 2+ patterns, or when splitting a group that outgrew its budget, as `dataflow.md` was split from `semantic.md`)
2. Add entry using the template: Severity, Applies when, What looks safe, What breaks, Detection, Example, Prior art
3. Add row to Quick Index above with the group link
4. If group file exceeds ~120 lines, split it
