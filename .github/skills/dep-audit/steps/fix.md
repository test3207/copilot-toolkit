# Applying a fix

Read at Step 5 of the dep-audit skill, once the user approved the scope and the branch exists.
Take the fixes in the priority order Step 5 gives.

**Root-dep upgrade:**

- Run `npm update <package>` in the affected location.
- Verify the transitive dep updated via `npm ls <vuln-package>`.

**Override (same-major or cross-major):**

- Edit `package.json`: add entry to the `overrides` section.
- Use an exact version (not a range) for security overrides.
- **Direct-dep conflict check**: if the package is also a direct dependency with a different range, use a scoped override (`"parent": { "pkg": "version" }`) instead.
- If the project uses `resolutions` (yarn/legacy), update that too.
