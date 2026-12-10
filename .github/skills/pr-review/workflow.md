# PR Review Workflow

Orchestration guide for `/pr-review review pr <prId>`. Main agent follows these steps; detailed API params and templates are in [reference.md](reference.md).

## Why the new section-file model (v3.2)

Prior versions had subagents return the full analysis as the response message. The main agent then appended each response to `review.md`. When a subagent's response was large, the runtime spilled it to a `chat-session-resources/.../content.json` blob and the main agent had to read it back -- the analysis ended up in main-agent context anyway. This funneled 4 large analyses through main context and triggered early auto-compaction.

v3.2 contract:
- Each subagent **writes its full analysis directly to its own section file** under `pr-review/{repo}/{prId}/sections/`.
- Each subagent **returns a compact summary** (findings list + severity counts + section-file path) as its response message.
- Main agent works only from the compact summaries to decide verdict + build Action Items + TL;DR.
- `review.md` is assembled by **terminal concat** of the section files (the main agent does not read full sections during assembly).
- PR Comment body is also concat-assembled and posted via REST API in terminal (no main-agent body load).

Section files (natural sort gives final `review.md` order):

| File | Owner | When written |
| ---- | ----- | ------------ |
| `sections/00-header.md` | main agent | Step 5 |
| `sections/05-tldr.md` | `tldr` recipe, from the main agent's `result.json` | Step 8 (TL;DR + Action Items) |
| `sections/10-intent.md` | main agent | Step 6 |
| `sections/15-design.md` | pr-design-reviewer | Step 7d |
| `sections/20-logic.md` | pr-logic-reviewer | Step 7a |
| `sections/30-impact.md` | pr-impact-analyzer | Step 7b |
| `sections/40-quality.md` | pr-quality-checker | Step 7c |
| `sections/50-validation.md` | pr-finding-validator | Step 7e (conditional) |
| `sections/90-icm.md` | main agent | Step 8 (only if PR fixes ICM) |

Output artifacts (NOT inside `sections/`, so they don't get re-included by the concat):

| File | Owner | Purpose |
| ---- | ----- | ------- |
| `link-patterns.json` | main agent (Step 5 script) | The provider's auto-link patterns as JSON, for the Step 7 subagents and the Step 9.1b gate |
| `result.json` | main agent (Step 8) | Verdict, metrics, Action Items and the findings that are not Action Items: the one source of `05-tldr.md` and `review.json` |
| `review.json` | main agent (Step 8 `tldr` script) | The machine-readable review (schema `pr-review/v1`) for a caller or agent; also embedded in `pr-comment.md`. Fields: [reference.md](reference.md#resultjson-and-the-tldr-section) |
| `review.md` | main agent (Step 9.1) | Concat of `sections/*.md` -- canonical local record (full subagent analysis) |
| `pr-comment.md` | main agent (Step 8) | The curated, validated review: verbatim body posted to the PR thread in Step 9.2. What it shows and what stays local only: [reference.md](reference.md#pr-comment-artifact-template). |

## Rules

1. **Local-first, post-mode-gated** - Always save content locally before any remote change. Step 9.2 posts the PR comment only as `post-mode` allows ([steps/finalize.md](steps/finalize.md) 9.2).
2. **Section files are the canonical record** - Each step writes to its own section file. The final `review.md` is a concat artifact, regenerated from sections any time.
3. **Never replace full PR description** - Only add/modify specific sections when explicitly requested.
4. <!-- layer 4 (toolkit #24): the main agent does not read subagent response blobs. This rule owns it; other files point here. -->**No main-agent reads of `chat-session-resources/*/content.json`** - If you find yourself about to read one, STOP: it's a subagent response blob. The new contract returns small summaries; if you see a blob, the subagent violated its output contract -- log and proceed with the summary it returned, do not read the blob.
5. **Terminal discipline (runtime)** - ad-hoc probes and throwaway scripts the main agent runs during a review follow the shared **Terminal Safety** rule (the `## Terminal Safety` section of the consumer's `copilot-instructions.md`; the review subagents have no terminal): no inline multi-line shell/node -- write a `.mjs` to `tmp/` and run it. The failure-mode rationale lives there, not here.

---

## Step files

Workflow is split into three step files to keep this orchestrator under budget. Read each one **only when its steps are next**:

| File | Steps | Read when |
| ---- | ----- | --------- |
| [steps/prep.md](steps/prep.md) | 0–5: resolve provider, PR info, threads, isolated worktree, diff, section dir + header | Before Step 0. |
| [steps/analyze.md](steps/analyze.md) | 6–7: intent + parallel subagent dispatch (7a/b/c/d) + conditional 7e validator | After Step 5 completes. |
| [steps/finalize.md](steps/finalize.md) | 8–9: verdict + Action Items + assemble + post + remove worktree | After Step 7 (or 7e) completes. |

Cross-file references: subagent prompts (in `.github/agents/pr-*.md`) call out "Step 9.1b hard gate" by name only -- they do not read the workflow files. The auto-link safe-replacement table they need comes from `providers/{pr-platform}.md`, as the `link-patterns.json` Step 5 builds, not from here.

---

## Anti-Summarization Rule

<!-- layer 4 (toolkit #24): the comment is assembled from files, never rewritten from memory. This section owns the rule; other files point here. -->

The PR Comment body (`pr-comment.md`) MUST be assembled by the `pr-review-assemble.mjs comment` recipe (which pulls the section files + wraps them in the collapsible structure) via terminal, NOT rewritten by the main agent from memory. The reference template shows the exact recipe + `comment-meta.json` fields.

Do NOT:

- Rewrite findings from memory or conversation context
- Condense tables in the included sections into summary counts (e.g., "3 High issues" instead of the actual 3 rows in `50-validation.md`)
- Hand-edit the assembler's collapsible structure -- the curated section set and the outer wrapper are the assembler's job, driven by the provider's `commentCapabilities` ([reference.md](reference.md#pr-comment-artifact-template)).

**Verification before Step 9.2**: `pr-comment.md` holds the hidden `review.json` block (unless the provider sets `data` to `none`), the header, the TL;DR with its Action Items, and a collapsed block for each curated section that exists or a line saying the length limit left it out (dozens of lines for a non-trivial PR). A handful of lines means the assembly silently broke: re-run it.

## Flow Summary

```text
0:   Resolve provider (registry.pr-platform -> providers/{name}.md)
1-4: PR info (provider getPrInfo) + comments (provider getThreads; skipped in clean mode) + isolated worktree + diff
  v
5:   Create sections dir + link-patterns.json (scripts) + write 00-header.md (main agent)
  v
6:   Intent analysis -> write 10-intent.md + anti-pattern trigger scan (main agent, no source reads)
  v
7:   Parallel subagent dispatch (x4)
     7a -> writes 20-logic.md, returns compact summary
     7b -> writes 30-impact.md, returns compact summary
     7c -> writes 40-quality.md, returns compact summary
     7d -> writes 15-design.md, returns compact summary
  v
7e:  IF Medium+ findings: dispatch validator -> writes 50-validation.md, returns verdicts (conditional)
  v
8:   Main agent builds verdict + Action Items from SUMMARIES only
     -> writes result.json -> tldr script renders 05-tldr.md + review.json
     -> writes 90-icm.md (conditional) -> comment script builds pr-comment.md
  v
9.1: Terminal concat sections -> review.md
9.2: Provider postComment (pr-comment.md body -> PR thread) -- gated by post-mode (confirm asks / auto posts / skip never)
9.3: git worktree remove -- unconditional finalizer (runs even if 9.2 declined/skipped/errored; user's tree was never touched)
9.4: Final reply starts with the Result line (review.json path, verdict, counts, comment URL)
```
