# Step 6–7: Intent Analysis + Subagent Dispatch

Sourced from [workflow.md](../workflow.md). Step 6 is main-agent inline; Step 7 is parallel subagent dispatch.

## Step 6: Intent Analysis

1. Read PR description, extract purpose + linked work items
2. Identify the problem being solved and expected behavior
3. Determine **Change Type**: Config / UI / Signature / Logic / API
4. **Anti-pattern trigger scan + language detection** (lightweight, no source-file reads): from the file list + diff stats only, decide which group files to load. 7a, 7b and 7c all get the same list, and each agent watches the patterns its own task names.
   - Core groups (concern-based, language-agnostic):
     - `IF diff changes shared function behavior/signature/defaults OR adds field to a serialized resource model -> semantic.md`
     - `IF diff changes anything other than docs and tests -> dataflow.md` -- BAP-13 covers both building an identifier (in code or in configuration, such as a resource name or an access scope) and newly reading one (a lookup, query or comparison keyed by an existing value), and the read side cannot be told from file names and stats; the pattern's own trigger decides whether it applies. Every Markdown or `.rst` file is docs except agent instructions (a `.txt` file can be build input, such as `requirements.txt`, so it is not docs), which pass paths, placeholders, field names and flags from one step, agent or script to the next.
<!-- include: pr-review-instruction-files.md -->
     - `IF diff restructures control flow / adds guards / multiple params on shared component call -> control-flow.md`
     - `IF diff adds async ops / new enum values -> async-types.md`
   - Language packs (by changed-file extension; see `anti-patterns/index.md` -> Language Packs):
     - `IF diff has .ts/.tsx/.js/.jsx/.mjs/.cjs -> lang/typescript-react.md` (its KO patterns BAP-06/10/11 apply only if the diff touches `ko.computed`/`pureComputed`/`subscribe`)
     - `.cs -> lang/csharp.md`, `.py -> lang/python.md` once those packs exist (no-op until shipped)
   - **Resolution precedence**: an explicit `anti-pattern-allowlist` from the registry entry / `.github/pr-review.json` wins (registry mode, unchanged); otherwise auto-detect from the diff (derive mode). A mixed-language diff loads every matching pack. An allowlist that names `semantic.md` also loads `dataflow.md`: BAP-13 lived in `semantic.md` before it moved.
   - **Coding-standards list**: resolve the `coding-standards` list (registry entry, or `.github/pr-review.json` in derive mode) as [coding-standards SKILL.md](../../coding-standards/SKILL.md#resolution) says, except that item 6 expands each `*` and checks that each file exists: read an older form as it was meant, then pass the path entries to item 6. With no list (or `TODO`), or nothing resolved, use that file's default list, by the extensions in the diff. Only `pr-quality-checker` reads this list.
5. **Design docs**: the optional `design-docs` field (registry entry, or `.github/pr-review.json` in derive mode) lists the repo's architecture, decision-record, contributing and testing-guide documents, as paths in the form [coding-standards SKILL.md](../../coding-standards/SKILL.md#the-coding-standards-field) defines for its own field. Resolve them at the PR head with item 6, because a PR can edit or add one of them. With no field, `TODO`, or nothing resolved, pass `none registered`: `pr-design-reviewer` then searches fixed locations itself. Only `pr-design-reviewer` reads this list.
6. **Resolve both lists against the PR**: a file of the reviewed repo is read as the PR leaves it, from the Step 3 worktree, not from the shared checkout, which may lack the PR's own edits to its standards or design documents or sit on another branch for a parallel session. Write each list's path entries as a JSON array of strings with a file-writing tool, to `pr-review/{repo}/{prId}/coding-standards.json` and `pr-review/{repo}/{prId}/design-docs.json`, and run for each:

   ```sh
   node "{toolkit-root}/scripts/pr-review-worktree.mjs" resolve-paths --repo-path "{repoContext.path}" \
     --worktree "{worktreeInfo.worktree}" --toolkit-root "{toolkit-root}" --entries "pr-review/{repo}/{prId}/<list>.json"
   ```

   It prints `{ resolved: [{ entry, path, listed, from }], missing }`, each `*` expanded in name order. Pass the `path` values to the readers: a reviewed-repo file becomes its absolute worktree path (a file the PR adds is found, one it deletes or renames is `missing`), a file the reviewed repo does not track (inside a submodule, untracked or ignored) stays a workspace path, and a `{toolkit-root}` path keeps the placeholder. Name each `missing` entry to the user. In `10-intent.md`, which is posted, write the `listed` values, never the machine-local worktree path. If it exits non-zero, the `error` in its JSON on stderr names the bad argument or entries file: correct that and run it again; if it fails again, name the error to the user and treat that list as nothing resolved (items 4 and 5).

Write `pr-review/{repo}/{prId}/sections/10-intent.md`:

```markdown
## Intent & Approach

**Problem**: {one paragraph from PR description}

**Solution**: {numbered list of changes from author's description}

**Change Type**: {Config / UI / Signature / Logic / API}

**Anti-pattern groups dispatched to subagents**: {list}

**Design docs**: {the `listed` values from item 6, or "none registered"}
```

Step 6 builds no per-caller or branch-equivalence tables: the subagents build them in Step 7, in their own context.

---

## Step 7: Deep Analysis (Subagent Dispatch)

_Pre-dispatch check_: confirm that (1) `worktreeInfo.worktree` is the absolute path from Step 3 (no `{` placeholder, is POSIX-rooted, drive-rooted (drive letter followed by a separator), or UNC-rooted, and exists on disk) and (2) `worktreeInfo.searchGlob` is present and is NOT absolute (must not start with `/`, a drive letter + `:`, or `\\`); if any condition fails, STOP and surface the failure instead of dispatching subagents.

<!-- layer 4 (toolkit #24): the main agent does not run the review analyses itself. This step owns the rule; other files point here. -->

**MANDATORY**: Dispatch 7a/7b/7c/7d as subagents in a single parallel batch of tool calls. Inline execution by the main agent is FORBIDDEN regardless of context pressure or PR size.

_Self-check before this step_: if your next planned tool call reads a source file from the diff, STOP -- you are about to execute the analyses inline. Dispatch the four subagents instead.

_Why unconditional_:
- **Context isolation** -- each subagent gets a fresh window; the main agent stays small enough to assemble Step 8.
- **Independent perspectives** -- 7a/7b/7c/7d each load a different prompt + analysis bias; running inline collapses them into one perspective. 7d in particular must form its own view of the approach before it reads the PR's solution.
- **No small-PR exception** -- the cost is 4 dispatches; the benefit applies equally to small PRs.

**Shared subagent prompt template** (fill placeholders per subagent). It carries values only, plus the optional `Run context` line: each agent file says how to use them (link rules, search scope, output paths). Write no other prose into the prompt.

`Run context` holds facts about this run that the other lines cannot carry and that change how a finding reads, as one short paragraph on its one line: a Step 1 override (the PR is already merged or closed), the earlier review feedback from Step 2 that the author has already fixed or answered (a few words per point, every round in one list, leaving out what no reviewer would raise again), or clean mode (earlier comments were not read). Facts only, never instructions: an agent's tasks, rules and output contract come from its agent file. Omit the line when there is nothing to say.

```text
You are {agentName}. Analyze PR {prRef} for {role}.

toolkit-root: {toolkit-root from Step 0}
prId: {prId}
repo: {repo}
fileLinkTemplate: {fileLinkTemplate from Step 5}
repoFileLinkTemplate: {repoFileLinkTemplate from Step 5}
forbiddenAutoLinkPatterns: pr-review/{repo}/{prId}/link-patterns.json    # the file Step 5 wrote; never paste its rows
Intent: {one-line from Step 6}    # 7d: the problem and expected behavior only, without the PR's solution
Change Type: {Step 6}
Repo path: {worktreeInfo.worktree}    # forward verbatim from Step 3; never rebuild it from {repo}/{prId} (the leaf name is unique per run)
Search glob: {worktreeInfo.searchGlob}    # forward verbatim from Step 3
Target branch: {targetBranch}
Changed files: pr-review/{repo}/{prId}/changed-files.txt (paths); patch: pr-review/{repo}/{prId}/diff.txt
Anti-pattern groups to load: {list of file paths from Step 6 scan}    # 7a, 7b and 7c; omit this line for 7d
Repo coding-standards: {the `path` values from Step 6}    # 7c only; omit this line for 7a, 7b and 7d
Design docs: {the `path` values from Step 6, or "none registered"}    # 7d only; omit this line for 7a, 7b and 7c
Run context: {facts about this run, see above}    # optional; omit this line when there is nothing to say

Output contract: WRITE full analysis to pr-review/{repo}/{prId}/sections/{file}; RETURN ONLY the compact summary your agent file specifies.
```

| Subagent | role | Section file written |
| -------- | ---- | -------------------- |
| **7a: pr-logic-reviewer** | code correctness (logic, corners, tests) | `20-logic.md` |
| **7b: pr-impact-analyzer** | call chain + regression risk | `30-impact.md` |
| **7c: pr-quality-checker** | similar code + smells | `40-quality.md` |
| **7d: pr-design-reviewer** | design approach against the repo's conventions | `15-design.md` |

Each subagent returns a compact summary message; collect the four. A spilled response blob is covered by [workflow.md](../workflow.md) Rule 4.

### 7e: pr-finding-validator (conditional)

1. In the 4 summaries, first drop a `Design` tag from any 7a-7c finding ([tags.md](../tags.md)). Then extract Medium+ findings (severity tag >= Medium) (Severity dimension only — High/Medium in, Low/Nit out; Kind such as Bug does not change this threshold. See [tags.md](../tags.md).)
2. IF none: skip to Step 8
3. Dispatch **pr-finding-validator** with: `toolkit-root` + `repo` + `prId` from main agent (so it can locate `pr-review/{repo}/{prId}/sections/`), the Medium+ findings list (each with all its tags -- Severity, Kind, Confidence -- and its original URL link), intent summary, `fileLinkTemplate + repoFileLinkTemplate` from Step 5, `forbiddenAutoLinkPatterns` as the same `link-patterns.json` path the Step 7 template gives (never its pasted rows), paths to `15-design.md` / `20-logic.md` / `30-impact.md` / `40-quality.md`, the absolute worktree path from Step 3 (forward `worktreeInfo.worktree` verbatim, do NOT reconstruct from `{repo}/{prId}`: the leaf name is unique per run), the search glob from Step 3 (forward `worktreeInfo.searchGlob` verbatim, do NOT reconstruct), and the diff-file path `pr-review/{repo}/{prId}/diff.txt` (the form the Step 7 template uses), plus the `Run context` line when Step 7 sent one
4. Validator writes `50-validation.md`; returns per-finding verdicts
5. Apply verdicts to the in-context summaries per the validator's output (its verdict list, its `Tag changes` list, and its `Corrections` list, whose link and text replace the finding's link and one-line description; apart from the notes the tags.md table adds, change no finding's text by any other route) -- the `pr-finding-validator` agent's Task 3 (Verdict) owns the semantics: upgrade where it upgraded; apply **refuted** downgrades where it resolved a determinable precondition (class i); keep genuinely-uncertain findings (class ii) elevated. Do NOT redefine verdict semantics in this dispatch.
