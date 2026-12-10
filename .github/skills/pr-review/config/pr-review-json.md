# Optional `.github/pr-review.json`

Loaded on demand by SKILL.md Step 0 step 3 (derive mode), which merges these fields into `repoContext`.

A consumer-owned file at the **reviewed repo's** root, used only in derive mode to supply the bits a git remote cannot reveal (and to override derived defaults). All fields optional; absent file = pure derivation + defaults. Registry mode ignores it (the registry entry wins).

```jsonc
{
  "pr-platform": "ado",            // override the derived platform if needed
  "gh-access": "auto",             // GitHub only: auto|cli|rest — override the preflight-resolved access method (ADO always uses REST)
  "repo-guid": "<guid>",            // skip the REST "get repo by name" lookup if known
  "resource-guid": "<guid>",        // sovereign-cloud resource id (not derivable)
  "tenant": "<tenant-guid>",        // sovereign-cloud tenant (not derivable)
  "target-branch": "main",          // override; normally taken from the PR object
  "coding-standards": ["{toolkit-root}/skills/coding-standards/common.md", ".github/copilot-instructions.md"],  // paths; override language autodetect
  "anti-pattern-allowlist": ["semantic.md", "control-flow.md"],  // restrict groups (naming semantic.md also loads dataflow.md)
  "design-docs": ["./ARCHITECTURE.md", "docs/adr/*.md"],  // paths; the design reviewer's conventions (else it searches fixed locations)
  "pr-template": ".github/pull_request_template.md",   // enable template checks
  "worktree": {                     // OPT-IN worktree enrichment (TRUSTED repos only; default OFF)
    "submodules": false,            // false | true | "recursive" — `git submodule update --init [--recursive]` in the worktree
    "setup": ["npm ci"]             // shell commands run in the worktree so subagents get type info (compile errors, find references)
  }
}
```

Any present field augments/overrides the corresponding derived value. The schema mirrors the registry entry keys so registry mode and derive mode stay interchangeable.

**The `worktree` block is the one exception to "registry mode ignores this file".** It is L3-owned (the repo knows its own build), so its precedence is **reviewed-repo `.github/pr-review.json` > registry entry `worktree` > default OFF** — even in registry mode. Step 3's `scripts/pr-review-worktree.mjs` reads it from the **base checkout** (never the PR source branch), so a malicious PR cannot inject `setup` commands. Enable it **only for repos you trust**: `submodules` exercises the recursive-clone RCE surface (CVE-2018-11235) and `setup` runs arbitrary shell (postinstall RCE). Any enrichment failure degrades to a non-blocking warning; when nothing is configured in plugin mode the script emits a one-line hint the main agent surfaces once.
