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

### result.json and the TL;DR section

Step 8 writes `pr-review/{repo}/{prId}/result.json`. The `tldr` recipe checks it, renders `sections/05-tldr.md` from it and writes `review.json`, so the human and the machine form never disagree. Its fields, all of them (an unknown field is refused, so a misspelled one cannot fall back to its default):

```json
{
  "headSha": "<the PR head commit SHA the file links carry>",
  "verdict": "Approve | Approve with Comments | Request Changes",
  "summary": "<one paragraph on one line: what the PR does, is it correct, main concerns>",
  "metrics": {
    "riskLevel": "Low | Medium | High", "filesChanged": 5, "linesAdded": 48, "linesDeleted": 34,
    "logicComplexity": "Low | Medium | High", "testCoverage": "OK | Gap | N/A",
    "designFit": "Fits | Fits with concerns | Rework suggested"
  },
  "cleanMode": false,
  "actionItems": [{
    "severity": "High | Medium | Low | Nit", "kinds": ["Bug"], "needsConfirm": false, "blocking": true,
    "path": "src/a.ts", "startLine": 42, "endLine": 44, "url": "<the finding's file link, verbatim>",
    "description": "<one line, without tags>",
    "source": "logic | impact | quality | design",
    "validation": "confirmed | upgraded | theoretical | refuted | unverifiable"
  }],
  "notActioned": [{ "description": "<the finding>", "reason": "<refuted / the gate it failed / not for this PR, and why>" }],
  "coverage": { "analyzed": ["src/a.ts"], "sampled": [], "skipped": ["vendor/x.js"] }
}
```

- Optional, with their defaults: `cleanMode` (false), `kinds` ([]), `needsConfirm` (false), `blocking` (false), `endLine` (`startLine`), `notActioned` ([]), `coverage` (null; set it only when `contextPressure = high`), and `validation` on a Low or Nit finding the validator did not see (null).
- Beyond the types, `tldr` refuses what [tags.md](tags.md) and [decision.md](decision.md) rule out: `Design` on a finding whose `source` is not `design`; a Medium+ item without `validation`; `refuted` on anything but a Nit without `needsConfirm`; `unverifiable` without `needsConfirm`; `needsConfirm` after `confirmed`, `upgraded` or `theoretical`; a `theoretical` Design finding at any severity but Low; `blocking` on anything but a Bug at Medium+ or a Design at High without `needsConfirm`; a Design at High without `needsConfirm` that is not `blocking` (a Bug's `blocking` stays the main agent's call, since it needs a standard-workflow repro); `blocking` on a `theoretical` finding (only unusual input triggers it); and a blocking item under a verdict other than Request Changes.

The rendered `05-tldr.md`: the items sorted and numbered, each with its tags in the [tags.md](tags.md) order and its link built from `path`, the lines and `url`.

```markdown
## TL;DR

**Verdict: Request Changes**

{summary}

| Metric | Value |
| ------ | ----- |
| Risk Level | Medium |
| Files Changed | 5 |
| Lines Changed | 48 / 34 |
| Logic Complexity | Low |
| Test Coverage | Gap |
| Design Fit | Fits |
| Blocking Issues | 1 |

> Clean mode: earlier PR comments were not read, so this review may repeat feedback already given.

## Action Items

2 items for author response (tags per tags.md — Severity -> Kind -> Confidence):

- [ ] **[High]** **[Bug]** `A1` [src/a.ts#L42-L44](<url>) -- Description.
- [ ] **[Low]** **[Style]** `A2` [src/b.ts#L15](<url>) -- Description.

**Not Action Items** (no change asked in this PR):

- {description} -- {reason}

### Coverage Note

- Analyzed in depth: `src/a.ts`
- Skipped: `vendor/x.js`
```

The clean-mode line, the Not Action Items list and the Coverage Note appear only when their field has something; zero items render as `(none)`.

`review.json` is the same review for agents, schema `pr-review/v1`: `schema`, `repo`, `prId`, `headSha`, `verdict`, `blockingIssues`, `summary`, `metrics`, `cleanMode`, `actionItems`, `notActioned` and `coverage`. Each item carries its `id` (`A1`..`An`, as in the TL;DR; unique within one `headSha`, not across review rounds) and its `endLine`, and no `url`: `path` and the lines at `headSha` locate it. A caller reads this file, or the copy in the posted comment ([PR Comment artifact template](#pr-comment-artifact-template)), instead of the markdown.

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

`comment-meta.json` = `{ "model": "<see Model name below>", "tool": "<Tool name from SKILL.md Quick Reference, default pr-review>", "version": "<Tool version from SKILL.md Quick Reference>", "verdict": "<optional; else review.json's verdict>", "wrap": <bool>, "collapse": [<section keys>], "data": "<top | bottom | none>", "maxLength": <number> }`. Take `wrap` / `collapse` / `data` / `maxLength` from the resolved provider's `commentCapabilities` section (defaults when the provider omits it: `wrap` true, `collapse` omitted = collapse every present curated section, `data` top, `maxLength` omitted = no limit; the curated section keys are `intent`, `design` and `validation`). ICM (`90-icm.md`) is NOT posted either -- it stays local-only in `review.md` for manual copy-paste into ICM.

**Data block for agents**: the assembler puts `review.json` into the comment as one hidden HTML comment: `<!-- ai-code-review:data v1`, a line that starts with "AI Code Review, machine-readable" and says what follows, the JSON on one line, then `-->`. With `data` top (the default) it is the first thing in the body, so an agent that reads the comment through the API finds the verdict and the Action Items before the human text and can stop there; `bottom` puts it after the comment, `none` leaves it out. A host renders it as nothing. The JSON writes `>` as `\u003e` after `--`, so no text in the review can end the comment early, and a JSON parser reads it back unchanged. The Step 2 digest of an earlier review drops it with the other HTML. Keep the existing consumers of the comment working: the marker does not start with `pr-review` (a parser can take any `<!-- pr-review...` comment for a head marker of its own), the signature words come right after it (a watcher can look for them near the start of the body), and each Action Item line starts with its tags (a parser can read them from there).

**Length limit**: when the comment is over `maxLength` characters, the assembler leaves out the curated sections in the order Design Review, Finding Validation, Intent until it fits, and says so in one line above the footer. The header, the TL;DR with its Action Items and the data block always stay; when they alone are over the limit, it writes no comment and exits `1` (Step 8 item 5).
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
