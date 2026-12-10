# Step 8–9: Verdict, Assemble, Post

Sourced from [workflow.md](../workflow.md). Step 8 builds the verdict and Action Items from the Step 7 summaries. Step 9 assembles by terminal concat and posts.

## Step 8: Verdict + TL;DR + Action Items + Comments

The main agent operates ONLY on the compact summaries returned by 7a-7e. Do NOT read the section files in this step, and settle no finding's precondition yourself: a `[needs-confirm]` the validator did not decide stays ([tags.md](../tags.md)).

1. **Determine verdict** using [decision.md](../decision.md):
   - Scan the findings that item 2 keeps as Action Items (apply the validator's tag changes and corrections); a finding item 2 drops does not count
   - If ANY such finding without `needs-confirm` is Bug at Medium+ with a standard-workflow repro, or Design at High after validation: verdict = "Request Changes", blocking_issues >= 1
   - Never derive verdict from overall regression risk -- derive it from the highest-severity individual finding
2. **Build Action Items** locally from the summaries:
   - Apply Action Items Construction gates (G1-G4) and its "not for this PR" rule in [decision.md](../decision.md#action-items-construction-anti-padding-rule) to every candidate item; drop items that fail
   - `Design` findings from 7d go through the same gates and take the same item format as every other finding: they are Action Items, not a separate list. A 7d finding that ends up no Action Item (refuted, dropped by a gate, not for this PR) gets a `notActioned` entry saying why, because the posted Design Review is pre-validation and still lists it.
   - Each surviving finding becomes one `actionItems` entry of `result.json` (item 3): its tags as `severity`, `kinds` and `needsConfirm` (closed sets in [tags.md](../tags.md)), the validator's verdict as `validation`, the agent that raised it as `source`, `blocking` when item 1 makes it force Request Changes, its one-line description, and its file link split into `path`, `startLine`, `endLine` and `url`. The subagent summaries return links as `[<repo-relative path>#L<startLine>(-L<endLine>)](<url>)`: take the path and lines from the link text (from the URL when the text is anything else) and copy the URL verbatim. Do NOT construct URLs yourself; the templates come from the provider file (see `providers/{pr-platform}.md`).
   - Do not sort, number or render the items: the item 3 recipe sorts them per [tags.md](../tags.md#sort-order-between-action-items) and numbers them `A1`..`An`. Zero items survive -> `actionItems: []`, rendered as `(none)` ([decision.md](../decision.md#action-items-construction-anti-padding-rule)).
3. Write `pr-review/{repo}/{prId}/result.json` with a file-writing tool, in the shape [reference.md](../reference.md#resultjson-and-the-tldr-section) gives, then render it:

   ```sh
   node "{toolkit-root}/scripts/pr-review-assemble.mjs" tldr --repo {repo} --pr-id {prId}
   ```

   It writes `sections/05-tldr.md` and the machine-readable `review.json` from that one file; never write either by hand. Exit `1` lists every field it refused in `problems`: fix them all in `result.json` and run it again. The Design Fit metric follows the `Design` findings after validation, so it can differ from the 7d `Assessment`: a High left without `needs-confirm` -> Rework suggested; else any Medium or High left -> Fits with concerns; else Fits. In clean mode (`priorComments = ignore`, Step 0) set `cleanMode`, so the posted comment says the PR's earlier comments were not read. IF `contextPressure = high` from Step 4: list the files analyzed in depth, sampled and skipped in `coverage`.
4. IF this PR fixes an ICM incident -> write `pr-review/{repo}/{prId}/sections/90-icm.md` with the ICM-comment template from [reference.md](../reference.md#icm-comment-section-file-template). Otherwise skip (the section won't be included in the concat).
5. Build `pr-review/{repo}/{prId}/pr-comment.md`, the verbatim PR-comment body, with the `pr-review-assemble.mjs comment` recipe and the `comment-meta.json` fields in [reference.md](../reference.md#pr-comment-artifact-template). That section owns what the comment shows (always visible, collapsed, not posted, the `review.json` block for agents) and why. Exit `1` because the comment is over the host's limit even without the curated sections: shorten the `summary` or the item descriptions in `result.json`, then run item 3 and this item again.

---

## Step 9: Assemble review.md + Post PR Comment + Return

### 9.1 Assemble `review.md` (terminal concat -- no context load)

```sh
node "{toolkit-root}/scripts/pr-review-assemble.mjs" review --repo {repo} --pr-id {prId}
```

Concatenates `sections/*.md` (filename order) into `review.md` with an explicit blank-line delimiter, so a section missing a trailing newline never collapses into the next heading.

### 9.1b File-link + auto-link sanity check (HARD GATE before posting)

Run the gate with the `link-patterns.json` that Step 5's `patterns` recipe built from the provider's `autoLinkForbiddenPatterns` table:

```sh
node "{toolkit-root}/scripts/pr-review-assemble.mjs" lint --repo {repo} --pr-id {prId} \
  --patterns pr-review/{repo}/{prId}/link-patterns.json
```

Never write or edit `link-patterns.json` by hand: when the gate exits `1` because the file is missing or unusable, re-run the Step 5 `patterns` recipe, then the gate. Both checks skip inline code, fenced code blocks and HTML comments. The gate checks (1) any markdown link whose target is not an absolute URL / anchor (workspace-relative -- forbidden), and (2) each provider pattern, matched only against text a host would auto-link: Markdown links (text and target) and URLs are skipped as well, since those are the providers' safe forms and a file permalink carries the head commit SHA.

Exit `0` = clean, proceed. Exit `3` = the JSON stdout lists `relativeLinks` and `autoLinks` (each with `pr-comment.md` line numbers + the safe replacement) -> STOP: fix the text where it comes from (the TL;DR and Action Items in `result.json`, then the Step 8 item 3 `tldr` recipe again; any other section in its section file), rebuild `pr-comment.md` with the Step 8 item 5 `comment` recipe (same `comment-meta.json`), re-run 9.1 to rebuild `review.md`, then re-run 9.1b: the gate reads, and 9.2 posts, `pr-comment.md`, not the section files. Do NOT proceed to 9.2 with violations.

### 9.2 Post PR Comment (gated by `post-mode` from Step 0)

Branch on `postMode`:

- **`confirm`** (default): show the verdict, Action-Item count, and the local `pr-comment.md` path, then ask the user to confirm. On **yes**, run the `postComment` recipe below; on **no**, skip posting (keep the local artifacts) and continue to 9.3.
- **`auto`**: run `postComment` immediately, no prompt (full hands-off).
- **`skip`**: do NOT post; report the local `pr-comment.md` path and continue to 9.3.

When posting, run the **postComment** recipe for the access method resolved in Step 0 (from `providers/{pr-platform}.md`):

- `cli` / `rest`: post via that method's recipe. If it fails, report the error and the local `pr-comment.md` path; do not improvise another transport.

### 9.3 Remove the isolated worktree (unconditional finalizer)

Runs on EVERY exit of Step 9.2 -- post succeeded, was declined (`confirm` -> no), skipped (`skip`), or errored. The review never touched the user's working tree, so there's nothing to restore -- just delete the per-review worktree. The same script that built it tears it down (idempotent: a partially failed run may have already removed it):

```sh
node "{toolkit-root}/scripts/pr-review-worktree.mjs" cleanup \
  --repo-path {repoContext.path} --repo {repo} --pr-id {prId}
```

Read the JSON output. If `removed` is `false`, surface a non-blocking warning built from whichever keys are present -- **both are optional and either can appear alone**: `leaked[]` lists worktree directories still on disk (with the real filesystem `error`, and `hidden`, which is `true` when a leaf `.gitignore` now hides the leftover from git status and workspace search), while `errors[]` lists conditions that are not a leaked worktree, such as a failure to enumerate the review directory. Relay the script's own `hint` string when it is present. A later setup deletes a leaked leaf once the handles are released: the next review of the same PR at once, any review after 24 hours. The output `*.md` files under `pr-review/{repo}/{prId}` live in the separate self-ignored tree and stay.

### 9.4 Final reply

Start the final reply with this line, so a caller that reads the reply finds the result before the prose: `Result: pr-review/{repo}/{prId}/review.json (verdict: <verdict>; Action Items: <n>; blocking: <b>; comment: <the posted URL, or "not posted">)`, with the counts from the Step 8 item 3 output.

## PR Comment Rules

When posting review comments to PR:

1. **Posting is gated by `post-mode`** (resolved in Step 0; 9.2 above branches on it). The provider's `postComment` recipe (Step 9.2) posts ONE resolvable comment/thread: ADO a new PR thread via `ado-rest.mjs post-comment`; GitHub a file-anchored **review comment** via `github-rest.mjs post-review-comment` (`subject_type=file`, terminal-only so the body never enters main-agent context).
2. **Fallback** — only where the provider documents one (GitHub: an automatic fall-through to a plain — non-resolvable — issue comment when the review-comment anchor is unavailable). ADO has a single REST path; if it fails, 9.2 above applies. Always create NEW comment / thread, never reply.
3. **AI attribution header is built INTO the section template** (see [reference.md](../reference.md) → PR Comment section file template):

   ```text
   ## AI Code Review

   *Generated by GitHub Copilot (<model_name>) | <tool_name> <tool_version>*

   ---
   ```

   - `(<model_name>)`: the `model` value of `comment-meta.json`, in parentheses; when `model` is empty the assembler leaves the parentheses out as well. What to write there, also when your system instructions name no model, is in [reference.md](../reference.md#pr-comment-artifact-template).
   - `<tool_name>`: the **Tool name** value from the SKILL.md Quick Reference table. Use exactly that string.
   - `<tool_version>`: the **Tool version** value from the SKILL.md Quick Reference table. Use exactly that string -- do not substitute a different version.
4. **Post the full assembled body** ([workflow.md](../workflow.md) Anti-Summarization Rule; its structure is in [reference.md](../reference.md#pr-comment-artifact-template)).
5. **ICM Comment is NOT posted to PR** — it is saved in `sections/90-icm.md` for manual copy-paste.
