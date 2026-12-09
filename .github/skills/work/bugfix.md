# Bug Fix Workflow

```text
Gather Info → Root Cause Analysis → [Confirm RCA] → Fix Design → [Confirm Fix] → Implement → Test → PR
```

Two confirmation points: root cause and fix design.

After fix design confirmed, read `shared.md` for Feature Gating → Implement → Test → PR steps.

---

## 1. Gather Information

**Possible inputs**: tracked-item id / URL, text description, screenshot, repro steps, session ID, time range, plus (if the consumer wired one in) an incident-system reference.

Steps:

1. Provider `getItem(id)` if a tracked-item id is available — returns `{ title, body, type, comments[], attachments[] }`. Extract repro / symptom / scope info from those fields.
2. **Incident-source (optional)** — IF registry declares `incident-source: <path>`, load that file now and follow its instructions to fetch incident context. The file is consumer-owned; the workflow body is incident-system-agnostic.
3. Read source code — locate related code from error message / blade / component name
4. Kusto query — if time / session info available and the registry names a Kusto source, query logs with `scripts/kusto-rest.mjs` (see [Kusto Query Templates](#kusto-query-templates) below)
5. Local debugging — guide user to reproduce when info insufficient

---

## 2. Root Cause Analysis

### 2.1 Classify investigation depth

| Depth | Trigger | Subagent dispatch |
| ----- | ------- | ----------------- |
| Light | Single-line typo, obvious null check, error message clearly identifies the bug | None — inline OK |
| Standard | Symptom + repro but root cause not obvious from one read | `work-rca-tracer` |
| Deep | Cross-layer / data-corruption / race condition / regression of unknown origin | `work-rca-tracer` **+** `work-impact-tracer` in parallel |

When unsure, escalate one level. Record the depth under the rules in
[rules/analysis.md](./rules/analysis.md) (read it now; it covers a depth the request
fixes).

### 2.2 MANDATORY tracer dispatch (Standard + Deep)

Before `[Confirm RCA]`, dispatch `work-rca-tracer` (and `work-impact-tracer` for
Deep) rather than writing anything; the SKILL.md MANDATORY table owns this rule.

Why: the main agent under context pressure tends to stop at the first plausible
patch site. The tracer walks the call chain to the actual origin and ranks hypotheses
so the user confirms the real cause, not a symptom layer.

Pass to tracer:
- Symptom, repro / context, initial code pointer (if any), repo path
<!-- include: work-explorer-dispatch-inputs.md -->

### 2.3 Required RCA artifacts (output to user BEFORE `[Confirm RCA]`)

1. **Problem definition** — symptom, when it occurs, who is affected, scope
2. **Code location chain** — first frame + upward call chain, each hop with `file#line`
3. **Data flow** (if data-related) — expected vs actual at each transform
4. **Hypothesis ranking** — 2-4 candidates with evidence-for, evidence-against,
   cheapest verification
5. **Impact assessment** — affected users, severity, when introduced (if cheaply found)

At Standard and Deep depth, each artifact above follows the subagent-fidelity rule in
`rules/analysis.md`: cite the tracer section that supports it (a code-location-chain frame, a
ranked hypothesis), or mark it `main-agent addition`.

### 2.4 RCA confirmation

Present artifacts (2.3) to user. **Wait for explicit confirmation of the root cause
before designing the fix.**

---

## 3. Fix Design

### 3.1 Required artifacts (output to user BEFORE `[Confirm Fix]`)

1. **Fix approach** — what changes, at which layer, why this layer (not the symptom layer)
2. **Reuse check** — is there an existing helper / pattern / DI seam that already
   handles this? Touching a smaller surface is always preferred.
3. **Regression risk table**

   | Touch | What could break | Detection | Severity |
   | ----- | ---------------- | --------- | -------- |

4. **Test cases** — verify fix works (happy path) + verify no regression + edge cases
5. **Rejected alternatives** (>=1) — what else was considered, why this approach wins

<!-- include: work-publish-design-confirm.md -->

At Standard and Deep depth, each artifact above follows the subagent-fidelity rule in
`rules/analysis.md`, citing the impact-tracer return. The regression risk table (§3.1.3) is the
most dangerous artifact to populate from memory — under context pressure the
main agent systematically underestimates blast radius. If §3.2 has already
dispatched the tracer, every regression-table row should cite a tracer row.

### 3.2 MANDATORY impact dispatch (Standard + Deep)

Before `[Confirm Fix]` at Standard or Deep depth, dispatch `work-impact-tracer` to
populate §3.1.3 (Regression risk table) from real call-chain data, not from your own
recall of the codebase; the SKILL.md MANDATORY table owns the no-write rule.

- Standard depth: dispatch `work-impact-tracer` against the chosen fix layer + the
  touch list derived from §3.1.1 / §3.1.2.
- Deep depth: same, AND re-dispatch `work-rca-tracer` if any hypothesis ranking
  has shifted since §2.4.

If `work-impact-tracer` was already dispatched in §2.2 (Deep RCA), you MAY skip
re-dispatch only when the fix layer matches the cause layer it already traced; any
other case requires a fresh dispatch scoped to the fix layer.

Why this rule exists: under context pressure the main agent fills the regression
table from memory of the RCA — which systematically underestimates blast radius
for cross-layer fixes. The tracer enumerates real callers; you do not.

### 3.3 Confirmation

**Wait for explicit user confirmation before implementing.**

---

## Kusto Query Templates

Resolve in this order (first hit wins):

1. **Registry `## Kusto Sources` section** (preferred, repo-scoped, multi-source supported) — a table with columns `Source | Cluster | Database | Query Map | Semantics`. Pick the source matching the symptom, then load its `Query Map` file (`.github/prompts/workflows/kusto/<file>.md`). Subagent / on-demand load — does not cost main-agent ctx upfront.
2. **Registry `kusto` flat field** (legacy single-source repos) — `cluster`, `db` and `filter`; use them directly.
3. **Repo-local map** — `<repo-path>/.github/prompts/monitor-query-map.md` if the submodule maintains its own templates. The cluster and database still come from the registry.

**Running a query.** Write the KQL to `tmp/work/<item-id>/query.kql` with a file tool, then run
`node "{toolkit-root}/scripts/kusto-rest.mjs" query --cluster <cluster> --db <database> --query-file tmp/work/<item-id>/query.kql`.
It prints `{ columns, rowCount, truncated, rows }` with at most 200 rows (`--max-rows <n>` up to 10000);
when `truncated` is true, narrow the query rather than raising the cap. To learn a source's shape, run
`show tables --cluster <cluster> --db <database>`, `show table-schema ... --table <name>`, `show functions ...`
or `show databases --cluster <cluster>`. The script is read-only: it refuses a control command (KQL that
starts with `.`). Use only clusters the registry names. It signs in through `az` with the cluster URL as
the token audience: exit 3 means `az` is not signed in; exit 4 with HTTP 401 means the token was refused
(`az login` to the cluster's tenant), HTTP 403 means signed in but not authorized on that cluster or
database, and "did not complete" means the query hit a limit and its rows would be incomplete: narrow it. Without a cluster in the registry there is no Kusto step; say so and continue with the other
inputs.

**Important: read the source's `Semantics` note before drawing conclusions.** Some sources (e.g. `synthetic-runner`) are internal probe results, NOT real user traffic — do not use their row counts to estimate user impact.
