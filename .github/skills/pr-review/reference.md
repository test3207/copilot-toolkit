# PR Review Reference

Detailed API parameters, templates, and pitfalls. Read on-demand when needed during review.

---

## Provider seam

Anything host-specific (URL formats, auto-link patterns, fetch/post recipes) lives under `providers/{pr-platform}.md`. The workflow loads the provider in Step 0 (see `providers/_index.md` for the contract). This reference file contains only host-agnostic content: section templates, decision rules, and review heuristics.

---

## Section File Templates

The workflow writes content into per-section files under `pr-review/{repo}/{prId}/sections/`. The final `review.md` is assembled by `pr-review-assemble.mjs review` (Step 9.1), which concatenates `sections/*.md` in filename order -- the numeric prefix gives natural ordering.

### Header section file template

In [steps/header-template.md](steps/header-template.md), read at Step 5 (kept out of this file so Step 5 does not load it whole).

### TL;DR section file template

Write to `pr-review/{repo}/{prId}/sections/05-tldr.md`:

```markdown
## TL;DR

**Verdict: Approve / Approve with Comments / Request Changes**

{One paragraph: what does this PR do, is it correct, main concerns; one clause for each finding that is not an Action Item and why (Step 8)}

| Metric | Value |
| ------ | ----- |
| Risk Level | Low / Medium / High |
| Files Changed | {N} |
| Lines Changed | {ins} / {del} |
| Logic Complexity | Low / Medium / High |
| Test Coverage | OK / Gap / N/A |
| Design Fit | Fits / Fits with concerns / Rework suggested |
| Blocking Issues | {count or 0} |

{If priorComments = ignore (clean mode), add this line: "> Clean mode: earlier PR comments were not read, so this review may repeat feedback already given."}

## Action Items

{count} items for author response (tags per tags.md — Severity -> Kind -> Confidence):

- [ ] **[High]** **[Bug]** [file.ts#L42](<the summary's link: fileLinkTemplate, or repoFileLinkTemplate for a file the PR does not change>) -- Description.
- [ ] **[Medium]** **[Design]** [file.ts#L60](<fileLinkTemplate ...>) -- Divergence, its anchor, and its cost.
- [ ] **[Medium]** [file.ts#L88](<fileLinkTemplate ...>) -- Description.
- [ ] **[Low]** **[Style]** [file.ts#L15](<fileLinkTemplate ...>) -- Description.

{If zero items survive the G1-G4 gates: write "(none)".}

{If contextPressure = high, append a "### Coverage Note" subsection listing files analyzed in depth / sampled / skipped.}
```

### Intent section file template

Already shown in [steps/analyze.md](steps/analyze.md) Step 6. Includes Problem / Solution / Change Type / Anti-pattern groups dispatched.

### ICM Comment section file template

Write to `pr-review/{repo}/{prId}/sections/90-icm.md` ONLY if the PR fixes an ICM incident:

```markdown
## ICM Comment

{Concise summary suitable for ICM incident timeline: verdict, blocking issues, regression risk. NOT posted automatically -- user copies to ICM manually.}
```

### PR Comment artifact template

Write to `pr-review/{repo}/{prId}/pr-comment.md` (NOT inside `sections/` -- lives one level up so the `review.md` concat in workflow Step 9.1 does not pull it in twice). The `pr-review-assemble.mjs comment` sub-command pulls in the section bodies ([workflow.md](workflow.md) Anti-Summarization Rule).

**Collapsible curated comment (since v3.6.0)**: the posted comment is one togglable block per review round. Always-visible = AI header + `## AI Code Review` title + TL;DR (verdict, metrics, validator-curated Action Items). The curated detail sections — Intent, Design Review and Finding Validation — are each emitted as a nested `<details>` block, collapsed by default, so the reader opens only what they need. The whole comment is wrapped in an outer `<details open>` (default-expanded; click the summary to collapse the entire round — this is what keeps a multi-round PR readable). Design Review (`15-design`) is posted although it is pre-validation: its assessment, reference sketch and peer comparison have no other place in the comment, and its block label says the Action Items carry the validated verdicts. The raw subagent analyses `20-logic` / `30-impact` / `40-quality` are **NOT** posted — they duplicate each validated finding 2-3x and, being pre-validation, can contradict the Finding Validation verdicts (e.g. show a claim the validator later refuted); they stay in `review.md` for local exploration (`cat pr-review/{repo}/{prId}/review.md`).

Write the review metadata to a JSON file with a file-writing tool (avoids shell-quoting the model name), then build the curated comment:

```sh
node "{toolkit-root}/scripts/pr-review-assemble.mjs" comment --repo {repo} --pr-id {prId} \
  --meta pr-review/{repo}/{prId}/comment-meta.json
```

`comment-meta.json` = `{ "model": "<see Model name below>", "tool": "<Tool name from SKILL.md Quick Reference, default pr-review>", "version": "<Tool version from SKILL.md Quick Reference>", "verdict": "<optional; else parsed from 05-tldr.md's **Verdict: ...** line>", "wrap": <bool>, "collapse": [<section keys>] }`. Take `wrap` / `collapse` from the resolved provider's `commentCapabilities` section (defaults when the provider omits it: `wrap` true, `collapse` omitted = collapse every present curated section; the curated section keys are `intent`, `design` and `validation`). ICM (`90-icm.md`) is NOT posted either -- it stays local-only in `review.md` for manual copy-paste into ICM.
**Model name**: your exact model name as your system instructions state it. Do not guess it, and do not take it from a list of models the instructions offer for another purpose, such as a tool's model parameter. A model named in the user's prompt or in the request that started this session does not count either: a session can run on another model than the one asked for. When the instructions name no model, write `""`: the header then reads `*Generated by GitHub Copilot | <tool_name> <tool_version>*`, without the parentheses. Never write a placeholder such as "model name not provided".
**Tool name** + **Tool version**: from the Quick Reference table in [SKILL.md](./SKILL.md).

---

## Description Update (Optional)

**Only when user requests:**

1. Read existing description (from Step 1)
2. Only ADD or MODIFY specific sections, preserve template structure
3. Save draft to `pr-review/{repo}/{prId}/updated-description.md`
4. Show diff, get user confirmation
5. Apply via the provider — use the `updateDescription` recipe from `providers/{pr-platform}.md` if it exists. If the provider does not document one, fall back to a manual paste by the user (do NOT attempt to PUT through a generic API call without provider guidance).

**Template sections to preserve:**

- Type checkboxes
- PR Author Checklist
