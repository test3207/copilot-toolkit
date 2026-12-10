# PR Review Action-Item Tag Taxonomy

Single source of truth for the tags `pr-review` puts on author-facing Action
Items. Every producer (the five `pr-*` subagents) and consumer
([steps/finalize.md](steps/finalize.md), [steps/analyze.md](steps/analyze.md),
[decision.md](decision.md), [reference.md](reference.md), [rules.md](rules.md))
references THIS file — none re-lists the set.

Subagent-loadable / on-demand (no strict size budget). Subagents do not read
the whole file at runtime — they carry the one-line allowlist inlined in their
output-format section and point here for meaning.

## Model: one Action Item carries tags from three orthogonal dimensions

| Dimension | Required? | Count | Closed set (ordered) |
| --------- | --------- | ----- | -------------------- |
| **Severity** | required | exactly 1 | `High` > `Medium` > `Low` > `Nit` |
| **Kind** | optional | 0..N (usually 1) | `Bug` · `Design` · `Style` · `Perf` · `Security` · `Test` · `Docs` · `A11y` |
| **Confidence** | optional | 0..1 | `needs-confirm` |

No tag outside these three sets may appear on an author-facing Action Item.
`[Suggestion]`, `[warn]`, `[Question]`, or any ad-hoc bracket tag are FORBIDDEN.

### Severity (axis-1) — "how much should I care"

- `High` — serious; fix before merge.
- `Medium` — should fix; non-trivial impact.
- `Low` — minor; fix if convenient.
- `Nit` — optional / pedantic; author may ignore.

Maps from the internal `High` / `Medium` / `Low` smell tiers in
[rules.md](rules.md) and the `**Severity**:` labels in
[anti-patterns/](anti-patterns/index.md). Those heading / label forms are
INTERNAL axis-1 tiers; the bracket tag here is the author-facing form.

### Kind (axis-2) — "what kind of problem"

- `Bug` — a functional defect: wrong behavior, regression, or violated
  invariant. Special: drives the verdict (see Verdict mapping).
- `Design` — the approach is not the right one for this repo: it reinvents an
  existing mechanism, diverges from an established convention, sits at the wrong
  layer or abstraction level, or makes the next case costly. Emitted only by
  `pr-design-reviewer`, always with an anchor in the repo: the validator checks
  a `Design` finding against the evidence in that reviewer's Design Review, which
  no other agent writes. A `Design` tag on another agent's finding is dropped;
  the finding keeps its other tags. Special: at High it drives the verdict (see
  Verdict mapping).
- `Style` — readability, naming, formatting, idiom.
- `Perf` — performance / resource cost.
- `Security` — security / input-trust / secret handling.
- `Test` — missing or weak test coverage.
- `Docs` — comments / documentation.
- `A11y` — accessibility (aria, keyboard, contrast).

Kind is optional. A finding may carry more than one Kind when it genuinely
spans categories (e.g. `[Bug]` + `[Security]`), but prefer the single most
relevant one.

### Confidence (axis-3) — "how sure are we"

- `needs-confirm` — the finding rests on an irreducibly-uncertain precondition
  (runtime-only data, external-system behavior, how a tool behaves when only
  running it shows that, or product / UX intent not in the repo) that the
  human / author must confirm; no review agent has a terminal. The
  `pr-finding-validator` sets it when its verdict is `unverifiable`. A reviewer
  (7a-7d) may set it on its own finding after settling what reading and
  searching the repo can answer, and names the open precondition in the
  finding, so the author can check it. A Low / Nit finding never reaches the validator,
  and the main agent settles no precondition itself (it works from the
  summaries, Step 8), so the reviewer's tag stays; on a Medium+ finding the
  validator's verdict decides (see the verdict table below).
  Default (no tag) = validated / normal confidence.

## Tag order WITHIN one Action Item

Fixed order so the list scans uniformly: **Severity → Kind → Confidence**.

```text
**[Severity]** **[Kind...]** **[Confidence...]**
```

Examples, as the `tldr` recipe of `pr-review-assemble.mjs` renders them (the
tags first, then the item's number; parsers of earlier comments read the tags
from the start of the line):

```text
- [ ] **[High]** **[Bug]** `A1` [file.ts#L42](<url>) -- description
- [ ] **[Medium]** **[Bug]** **[needs-confirm]** `A2` [file.ts#L88](<url>) -- description
- [ ] **[Medium]** `A3` [file.ts#L15](<url>) -- description        (severity only)
- [ ] **[Low]** **[Style]** `A4` [file.ts#L10](<url>) -- description

(`<url>` is the file link the File Reference URL Rule builds from `fileLinkTemplate` or `repoFileLinkTemplate`.)
```

## Sort order BETWEEN Action Items

1. Primary: Severity, high → low (`High` > `Medium` > `Low` > `Nit`).
2. Secondary: within the same Severity, an item whose Kind contains `Bug`
   sorts first, then one whose Kind contains `Design`.

The `tldr` recipe applies this order and then numbers the items `A1`..`An`
(Step 8); the main agent does not sort them.

## Verdict mapping (consumed by decision.md / finalize.md)

A finding forces **Request Changes** when ALL hold:

- Kind contains `Bug`, AND
- Severity ≥ Medium, AND
- simplest repro is a standard user workflow (not an edge case), AND
- it is not demoted by Confidence `needs-confirm` or a validator `refuted`.

A `Design` finding forces **Request Changes** when ALL hold:

- Kind contains `Design`, AND
- Severity is `High` after validation, AND
- it is not demoted by Confidence `needs-confirm` or a validator `refuted`.

Otherwise the finding is non-blocking (Approve / Approve with Comments per
[decision.md](decision.md)). Only an Action Item counts: a finding the
[decision.md](decision.md) gates drop, or one that is not for this PR, forces
nothing.

## Validator verdict → tag effect (from pr-finding-validator)

| Validator verdict | Effect on the Action Item tags |
| ----------------- | ------------------------------ |
| `confirmed` | keep Severity / Kind; drop a reviewer's `[needs-confirm]` |
| `upgraded` | recompute Severity / Kind at the higher level the validator sets; drop a reviewer's `[needs-confirm]` |
| `theoretical` | keep Severity / Kind; drop a reviewer's `[needs-confirm]`; note "triggerable only via unusual input" in the description. A `Design` finding instead drops to `[Low]` with the note "cost only if the repo grows" |
| `refuted` | drop from Action Items, or demote to `[Nit]` without `[needs-confirm]`; state the resolving fact |
| `unverifiable` | add (or keep) Confidence `[needs-confirm]`; keep Severity / Kind unless the validator raised them; add the "triggerable only via unusual input" note when the verdict line carries it |

How the validator picks the verdict is its own Task 3. The main agent applies
the validator's `Tag changes` list, which carries every tag change above.

## Rendering rules

- Author-facing Action Items: bold bracket form `**[Tag]**`, in the
  within-item order above. This is the ONLY author-facing tag form.
- Machine form (`result.json`, `review.json`): the same names as plain field
  values, `severity` (one Severity), `kinds` (the Kinds) and `needsConfirm`
  (true for `needs-confirm`). The `tldr` recipe refuses a value outside the
  closed sets, and the helper tests keep its sets equal to the allowlist below.
- The `High` / `Medium` / `Low` severity headings and `**Severity**:` labels
  are INTERNAL axis-1 tiers (analysis / anti-pattern files) that MAP to the
  Severity tag — not author-facing tags themselves.
- `[ok]` / `[issue]` / `[warn]` are INTERNAL section-analysis markers used
  inside `sections/20-logic.md` etc. They render in `review.md` but are NEVER
  Action-Item tags.
- Per-subagent `Counts:` / `Smell counts:` lines are INTERNAL informational
  metrics, not author-facing tags. Report them per dimension (Severity tiers,
  and any Kind counts separately) -- never merge a Kind (e.g. `Bug`) into the
  Severity tier list.

## Allowlist (hard rule)

Producers (the five `pr-*` subagents) and the main agent MUST emit only tags
from the three closed sets above on findings / Action Items. Any other bracket
tag is a taxonomy violation.

Each producer carries this line in its output-format section; the build writes
the same text into all five agent files and here:

<!-- include: pr-review-tag-allowlist.md -->
