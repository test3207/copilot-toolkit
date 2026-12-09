# Kusto Query Templates

Read at `bugfix.md` Step 1 (Gather Information), item 4, when the registry names a Kusto source.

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
