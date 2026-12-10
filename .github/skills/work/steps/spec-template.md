# Implementation spec template

Read at `shared.md` Implement step 1, before writing `tmp/work/<item-id>/spec.md`.
`work-implementer` and the closure validators read the spec you write, not this file.

Template (~25 lines):

```markdown
# Implementation Spec — Item <id>: <title>

## Context
- Intent: <one paragraph>
- Repo path: <from registry>
- Feature branch: <feature-branch>, from `<branch>` (a resumed run reuses this name)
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
the `oldForms` input that `closure-validation.md` needs, and at spec time the
old-to-new pair is the substance of what you are describing.
Reconstructed from memory at dispatch time it gets forgotten, and a rename nobody
names is a rename the detail validator never checks.

Fill **Coding standards** with paths: resolve the registry `coding-standards` list as
[coding-standards SKILL.md](../../coding-standards/SKILL.md#resolution) says; with no
list (or `TODO`), or when resolution leaves nothing, use that file's default list, by
the extensions of the Touch Points files. Never leave it empty: the implementer and
the detail validator read only these paths, each as given.

**Self-hosting entry.** When `{toolkit-root}` is the `build` directory directly
under the registry `path` (both resolved from the workspace root; for example
`path` `.copilot-toolkit` with `{toolkit-root}` `.copilot-toolkit/build`), the
registry build replaces the runtime this session and its subagents run from. Give
the build to the main agent in the spec (`run by: main agent`); the main agent
runs it at the PR step, or only checks it there while something else uses that
runtime ([pr.md](./pr.md), PR). Otherwise the implementer runs it. Quote old forms
and version lines from the source files on the feature branch (`shared.md`
Implement), never from their copies under `{toolkit-root}`: until that build, the
runtime may hold a build of an older checkout.
