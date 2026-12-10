# Feature Development Workflow

```text
Understand → Analyze & Design → [Review Confirm] → Estimate & Split → Implement → Test → PR
```

**[Review Confirm]** is the key checkpoint. Implementation starts only after confirmation.

After confirmation, run §3 Estimate & Split below, then read `shared.md` for Feature Gating → Implement; it sends you on to `steps/pr.md` for Test → PR.

---

## 1. Understand Requirements

**With tracked item**: Provider returned `{ title, body, type, parentId, comments[] }` from `getItem(id)`. Use those fields to summarize intent; confirm understanding with user.

**Without tracked item**: Clarify intent via discussion. Call provider `createItem({ type: "feature", title, body, parentId })`. If `parentId` omitted: provider uses registry `default-parent-wi` / `default-parent-issue` if set, otherwise asks the user.

---

## 2. Analyze & Design

### 2.1 Classify change type

| Type | Trigger | Analysis depth | Subagent dispatch |
| ---- | ------- | -------------- | ----------------- |
| Config / UI tweak | text / style / single-value config | Light | None — inline OK |
| Signature / shared helper | new shared function, new field on shared model | Medium | `work-architect-explorer` |
| Logic / cross-component | flag-gated branch, new flow, refactor across files | **Full** | `work-architect-explorer` **+** `work-impact-tracer` in parallel |

Record the classification before doing anything else, under the rules in
[rules/analysis.md](./rules/analysis.md) (read it now; it covers a depth the request
fixes). If unsure, escalate one level.

### 2.2 MANDATORY exploration dispatch (Medium + Full)

Before `[Review Confirm]`, dispatch `work-architect-explorer` (and
`work-impact-tracer` for Full) rather than writing anything outside `tmp/work/`;
the SKILL.md MANDATORY table owns this rule.

Why this rule exists: jumping to "code the obvious surface" without first mapping the
architecture is the #1 failure mode of the main agent. The subagents return DI seams,
reuse candidates, and a minimal intervention point that the main agent will not find
on its own under context pressure.

Dispatch both subagents **in parallel** (one batch of tool calls) when Full depth.
Pass to each subagent:
- Intent, repo path, tech stack
- Initial touch-point guess (if any)
- Constraints (feature gating? breaking-change policy? flight name?)
<!-- include: work-explorer-dispatch-inputs.md -->

### 2.3 Required design artifacts (output to user BEFORE `[Review Confirm]`)

After subagents return, the main agent assembles and presents these.
**No artifact = cannot leave Analyze.**

1. **Data / control flow** — text trace, each hop with `file#line`
2. **Touch-point table**

   | File | Layer | Why-here | Why-not-elsewhere |
   | ---- | ----- | -------- | ----------------- |

3. **Reuse table**

   | Existing pattern | Location | Reuse? (yes/partial/no) | How |
   | ---------------- | -------- | ----------------------- | --- |

4. **Minimal intervention point** — one paragraph: smallest change that
   satisfies intent, what was rejected, why the chosen seam beats alternatives
5. **Test cases** — happy path (required) + user-impacting error paths (required) + edge cases
6. **Code architecture** (Full only) — component structure, file organization,
   data flow between components

<!-- include: work-publish-design-confirm.md -->

At Medium and Full depth, each artifact above follows the subagent-fidelity rule in
`rules/analysis.md`: cite the subagent section that supports it, or mark it `main-agent addition`.

### 2.4 Confirmation

Present artifacts (2.3) + classification (2.1) to the user. **Wait for explicit user
confirmation before proceeding** (when the user authorized the run to continue without
questions, present them and go on: that authorization is the confirmation).

---

## 3. Estimate & Split

- Identify impact scope (already in touch-point table)
- Estimate effort
- If large: split into sub tasks via provider `addChildren(parentId, [{ title, body }, ...])`. Provider handles native hierarchy (ADO parent links) or substitute (GitHub task-list checkbox in parent body).

### Safe Rollout for Large / Breaking Changes

Progressive transition (use for >1 caller behavior change, schema migration,
flag-replacement, or any rollback-sensitive change):

| Phase | Action | Exit criterion |
| ----- | ------ | -------------- |
| 1. Parallel support | Keep old, add new alongside, flight controls selection | One example verified online |
| 2. Full migration | Migrate all to new, keep old as fallback | Monitor clean for N days |
| 3. Retire old | Remove old code, clean up flags | New solution stable |
