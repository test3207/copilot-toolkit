# Plan format

Read at Step 4 of the dep-audit skill, before you write the plan.

Return markdown with these sections:

1. **Audit summary** — table: Location | Critical | High | Moderate | Low | Total.
2. **Alert cross-reference** (if alerts provided) — table: Alert | Package | Found by (`npm audit` / alert only / both) | Status.
3. **Root-dep upgrade analysis** — table: Package | Location | Current | Latest | Resolves | Recommendation.
4. **Fix plan** — split into:
   - Must fix (HIGH + CRITICAL): # | Alert | Package | Version change | Strategy | Risk | Location | Resolves.
   - Optional (MEDIUM + LOW): same shape.
   - No fix available: Package | Reason.
5. **Dependency chains** — key `npm ls` traces for complex transitive paths.

Keep output concise. Group related vulnerabilities (same package, multiple CVEs).
