# Installing copilot-toolkit in a consumer repo

Three install channels are supported:

| Channel | Update mechanism | When to pick |
| --- | --- | --- |
| **Plugin** | Install `copilot-toolkit` from the marketplace `test3207/agent-plugins-marketplace`; VS Code plugin updates | Default for consumers. No mount and no build. A plugin install is per user, so a repository cannot pin its version. |
| **Submodule** | Explicit Git revision selection, followed by explicit build/init | Source maintainers. Source changes do not change the active runtime until a successful build, and every clone must build. |
| **Vendored package** | `install/vendor-package.mjs --ref <tag>` builds a tag and commits the result into the consumer repository | Consumers that need one exact version on every machine, with the files in their repository, and no plugin install or build per clone. |

Sync mode is retired; see [Migrating from sync mode](#migrating-from-sync-mode).

The toolkit's slash commands (`/work`, `/pr-review`, `/dep-audit`, `/tool-dev`,
`/onboard-repo`) are user-invocable skills; no prompt files are shipped. A plugin
install prefixes them, for example `/copilot-toolkit:work`.

A submodule mount or a vendored package uses:

* Mount path: `.copilot-toolkit/` (relative to consumer repo root).
* Settings snippet: `.vscode/settings.json` entries in
  [`install/settings-snippet.jsonc`](install/settings-snippet.jsonc).
* Discovery: VS Code Copilot Chat picks up `.copilot-toolkit/build/skills/`
  and `.copilot-toolkit/build/agents/` via those settings.

The consumer's own `.github/skills/`, `.github/agents/`, and
`.github/prompts/` keep working via VS Code's default discovery -- nothing in
this toolkit clobbers them.

Where a release tag belongs, this document writes a placeholder -- usually
`<tag>`, sometimes `vX.Y.Z`. Pick a real tag from
[Releases](https://github.com/test3207/copilot-toolkit/releases) and substitute
it. No specific version is named anywhere here, so there is nothing to go stale.

The workflows need no MCP server: Azure DevOps operations run through `az` and REST, GitHub operations through `gh`. See **MCP servers** below.

## Build and Init

Node 24 LTS or newer is required. A source checkout and a minimal runtime
package are different inputs:

| Selected input | Command from consumer root | Result |
| --- | --- | --- |
| Source Git checkout containing the builder | `node .copilot-toolkit/install/init.mjs --build` | Snapshot current inputs, validate a complete candidate, activate it, merge discovery. No Git advancement. |
| Already built package containing `build/` and `install/` | `node .copilot-toolkit/install/init.mjs` | Validate existing bytes and merge discovery; no builder, Git checkout or npm dependency needed. |
| Historical source-only tag | Follow that tag's setup | Do not attribute a source build to the consumer's Git checkout. |

Use `--consumer-root <path>` when invoking from another directory. The toolkit
mount comes from the entry script's location; the consumer comes from this flag
or the caller's cwd. Registry, review configuration, instructions, worktrees,
metrics and scratch output remain consumer-owned. Init never copies a project
instruction template automatically or modifies user-profile settings.

For self-hosting, run `node install/init.mjs --build` from the toolkit checkout.
Discovery uses `build/skills` and `build/agents` and explicitly disables the
matching source locations. For a later explicit rebuild without settings changes, run
`node scripts/build.mjs` from the source checkout. It does not fetch or update
Git, and it copies declared working-tree buffers byte-for-byte, except that a
Markdown file's `<!-- include: <name>.md -->` line is replaced by that build
fragment's text (provenance marks such a file `generated`). The finite
declaration is in `install/runtime.mjs`; a newly required runtime resource must
be declared there and in the independent expected-set test. Build-only inputs,
fragments included, are declared separately in `scripts/build.mjs`. To check that
the working tree builds without replacing `build/`, for example while a session
runs from it, run `node scripts/build.mjs --check`: it stages the build in a
temporary directory, validates it and removes it.

The runtime `build/` is a plugin: `plugin.json`, `skills/`, `agents/`,
`scripts/` and `templates/`. The ignored `build/provenance.json` records the full commit, relevant dirty
state and sorted SHA-256 input/payload identities. It contains no absolute
machine paths. Build output includes only declared runtime resources and the
package contains the original pinned JSONC parser; private preferences, tests,
authoring tools and repository metadata are excluded. Never edit built files.

Init preserves unrelated JSONC comments, formatting and settings, and keeps
deliberate disabled toolkit entries. It migrates old toolkit source entries and
the previous `build/.github/skills` and `build/.github/agents` entries to the
built paths, keeping their values. Malformed JSONC, duplicate/conflicting
ownership, corrupt packages and linked targets fail without resetting settings.
Required activation/settings writes are transactional: ordinary failures restore
the old runtime/settings. Restoration failure retains a recovery backup and
reports its location; inspect it before manual recovery or another attempt.
First-time failure does not wire an unusable runtime. These are ordinary-failure
guarantees, not concurrent-operation or crash-proof atomicity guarantees.

Exit `0` means completion, possibly with capability warnings; `2` means invalid
arguments; required failures are nonzero. Failed attempts report runtime
availability separately. Environment probes are read-only, at most 2.5 seconds
each (5 seconds for the slower Azure CLI) within a 15-second budget.
Missing task-specific tools/authentication and
unverified endpoint/proxy reachability warn rather than gate all tools. No
software installation, login, token printing or remote-update probe is performed.

Reload VS Code after initialization. Verify the ignored build is explicitly
discovered, source discovery is excluded, and a representative command loads
the built path. Filesystem validation is not editor acceptance. A vendored
package is a built package committed to the consumer repository; see
[Install as a vendored package](#install-as-a-vendored-package).

## Install as a plugin

The built runtime is a Copilot agent plugin, published to the marketplace
`test3207/agent-plugins-marketplace`.

**Prereqs**: VS Code with the Copilot harness and agent plugins enabled
(`chat.plugins.enabled`), Node.js 24+ and Git on PATH, PowerShell 7 (`pwsh`) on
Windows (`scripts/run-safe.mjs` does not fall back to Windows PowerShell), plus
`gh` or `az` as the workflow you use requires. A plugin install runs no init
diagnostics, so check these yourself.

1. Add the marketplace, either in the `chat.plugins.marketplaces` setting or
   through the Agent Customizations editor (Browse, then Configure Marketplaces).
2. Install `copilot-toolkit` from that marketplace.
3. Invoke commands with the plugin prefix: `/copilot-toolkit:work`,
   `/copilot-toolkit:pr-review` and so on. Subagents appear as
   `copilot-toolkit:<agent>`.

Consumer-owned files still live in the workspace:

* **Repo registry**, read by `/work` and `/dep-audit`:
  `.github/prompts/workflows/registry/index.md` with one row per repository and
  `.github/prompts/workflows/registry/<repo>.md` with its metadata. To register
  the workspace repository itself, use `.` as its path. The index row and the
  per-host fields are defined in the plugin's `skills/onboard-repo/steps/registry.md` and
  the `registryTemplate` of `skills/onboard-repo/providers/<host>.md`;
  `/onboard-repo` itself mounts other repositories as submodules and is not
  needed for this. Set `issue-tracker` to where tracked items live (`/work`
  defaults to `ado`), and replace the `build` placeholder with the command that
  builds and tests the repository (`/dep-audit` runs it to verify fixes). `/pr-review` also works without a registry: it derives the
    repository from the git remote and an optional `.github/pr-review.json`, and
    then reviews only PRs of that repository.
* Review settings (`.github/pr-review.json`, `.github/pr-review.local/`),
  project instructions and workflow outputs.

Update or uninstall the plugin in the Agent Customizations editor (Plugins), or
run **Chat: Update Plugins**. Use one channel per workspace: with a workspace
mount also enabled, VS Code 1.148 lists only the plugin copy of the skills, so
the mount's local build is ignored.

## Install as a vendored package

A vendored package is the built runtime plus its init, committed to the consumer
repository. Every clone has the pinned version: no plugin install and no build.

**Prereqs**: Node.js 24+ and Git on PATH, and network access to the toolkit
repository while vendoring.

From the consumer root:

```pwsh
Invoke-WebRequest "https://raw.githubusercontent.com/test3207/copilot-toolkit/<tag>/install/vendor-package.mjs" -OutFile vendor-package.mjs
node vendor-package.mjs --ref <tag>
Remove-Item vendor-package.mjs
git add .copilot-toolkit .vscode/settings.json
git commit -m "Vendor copilot-toolkit <tag>"
```

On a POSIX shell, download with `curl -fsSLo vendor-package.mjs <url>`. If the
tag predates the script, download it from `main`; it vendors any tag that has
`scripts/build.mjs`. `--ref` also accepts a full commit SHA.

The script fetches `<tag>` into a temporary checkout without line-ending
conversion and builds it with that revision's own builder. It writes the package
to `.copilot-toolkit/`: `build/`, the `install/` bootstrap, a `.gitattributes`
that keeps the committed bytes unconverted, so they match the recorded hashes on
every checkout, and a `.gitignore` that keeps your own ignore rules (`build/`, for
example) from leaving files out. It then runs the package's init, which merges
the discovery maps into `.vscode/settings.json`. `build/provenance.json` records
the source commit.

* **Update or roll back**: `node .copilot-toolkit/install/vendor-package.mjs --ref <tag>`,
  then commit `.copilot-toolkit` and `.vscode/settings.json`. The script replaces
  `.copilot-toolkit/` only when it is an unmodified vendored package; a Git
  checkout, edited package files or files the package does not own stop it with
  no changes. If init fails, the previous package is restored.
* **Uninstall**: delete `.copilot-toolkit/`, remove the toolkit entries from the
  discovery maps in `.vscode/settings.json` by hand, and commit.

Never edit vendored files; change the toolkit upstream and vendor again. Consumer
files (registry, review settings, instructions) are the same as for a plugin
install, listed above.

---

## Scenario 1: Fresh consumer + submodule

A new repo with no existing copilot toolkit config.

**Prereqs**

* Consumer repo is a git repo with an unmodified `.vscode/settings.json`
  (or none).
* Git and PowerShell 7 (`pwsh`) on PATH.
* Node.js 24+ on PATH. Use a supported LTS release; Node 24 LTS is recommended.
  The consumer-reachable helpers under `scripts/` are Node, and `run-safe.mjs`
  additionally needs PowerShell 7 on Windows.

**Steps** (run from the consumer repo root)

```pwsh
# 1. Add the submodule pinned to a release tag (see Releases, linked above).
git submodule add -b <tag> https://github.com/test3207/copilot-toolkit.git .copilot-toolkit

# 2. For a source tag containing build/init, explicitly build and merge discovery.
node .copilot-toolkit/install/init.mjs --build

# 3. Copy the project-instructions starter template and fill in the
#    {{PLACEHOLDER}} blocks. This is the system prompt loaded into every
#    chat session, so a missing copilot-instructions.md leaves the agent
#    without project context. The template is shipped under
#    .copilot-toolkit/build/templates/ and is intentionally NOT auto-installed;
#    every consumer fills it in by hand because the content (project
#    scope, tech stack, MCP mapping) is consumer-specific.
New-Item -ItemType Directory -Force -Path .github | Out-Null
Copy-Item .copilot-toolkit/build/templates/copilot-instructions.template.md .github/copilot-instructions.md
# Open .github/copilot-instructions.md and fill in every {{PLACEHOLDER}}
# block; delete OPTIONAL sections that don't apply to this consumer.

# 4. Commit the submodule pointer + settings + filled-in instructions.
git add .gitmodules .copilot-toolkit .vscode/settings.json .github/copilot-instructions.md
git commit -m "Add copilot-toolkit submodule (<tag>)"
```

**Verify**

1. Reload VS Code: `Ctrl+Shift+P` → `Developer: Reload Window`.
2. Open Copilot Chat. Type `/` and confirm skills from the toolkit appear in
   the menu (e.g. the names listed in
   [`README.md`](README.md#whats-in-here) under `.github/skills/`).
3. Trigger any skill end-to-end (the workspace's own slash commands should
   route correctly).
4. Confirm `.github/copilot-instructions.md` has no remaining
   `{{PLACEHOLDER}}` markers (`Select-String -Pattern '{{PLACEHOLDER' .github/copilot-instructions.md`
   should return nothing).

---

## Scenario 2: Existing consumer with custom root instruction + submodule

Consumer already has `.github/copilot-instructions.md`, their own
`.github/skills/`, and a populated `.vscode/settings.json`. Don't clobber
any of it.

**Prereqs**

* As Scenario 1.
* Init will structurally merge the consumer's existing JSONC settings.

**Steps**

```pwsh
# 1. Mount the submodule (same as Scenario 1).
git submodule add -b <tag> https://github.com/test3207/copilot-toolkit.git .copilot-toolkit

# 2. For a source checkout with build/init, preserve existing JSONC and build.
node .copilot-toolkit/install/init.mjs --build

# 3. Confirm the consumer's existing .github/copilot-instructions.md still
#    governs the project. The toolkit ships a STARTER TEMPLATE at
#    .copilot-toolkit/build/templates/copilot-instructions.template.md for fresh
#    consumers (see Scenario 1), but never writes to
#    .github/copilot-instructions.md directly -- your existing file is
#    untouched.
git status .github/copilot-instructions.md
# Expect: no change.

# 4. Commit.
git add .gitmodules .copilot-toolkit .vscode/settings.json
git commit -m "Mount copilot-toolkit submodule (<tag>)"
```

**Verify**

1. Reload VS Code.
2. Open Copilot Chat and trigger one of the consumer's own existing skills --
   confirm it still works.
3. Trigger one of the toolkit's skills -- confirm it now works too.
4. `git status` should be clean (no surprise modifications anywhere).

---

## Scenario 3: Upgrade to a newer release

> **If you kept a local copy of something the new release now ships** (a skill,
> an agent, or a prompt you had under your own `.github/`), delete your copy in
> the SAME commit that bumps the toolkit. Two files of the same kind declaring
> the same `name:` have no defined precedence -- VS Code may load either one, so
> a stale local copy can silently shadow the released version.

### Submodule mode

```pwsh
# Inspect what tags are available upstream.
git -C .copilot-toolkit fetch --tags
git -C .copilot-toolkit tag --list 'v*' --sort=-v:refname | Select-Object -First 5

# Pick a tag from the list above and check it out inside the submodule.
git -C .copilot-toolkit checkout <tag>

# Pin the new SHA in the parent repo.
git add .copilot-toolkit
git commit -m "Upgrade copilot-toolkit submodule -> <tag>"
```

If you originally added the submodule with `-b <tag>`, also update
`.gitmodules` if you want `git submodule update --remote` to follow the new
tag:

```pwsh
git config -f .gitmodules submodule..copilot-toolkit.branch <tag>
git add .gitmodules
git commit --amend --no-edit
```

After checking out the new tag, explicitly run
`node .copilot-toolkit/install/init.mjs --build`; updating the submodule alone
does not activate a new runtime.

### Plugin

Apply updates in the Agent Customizations editor (Plugins, then Check for and
Apply Updates) or run **Chat: Update Plugins**.

### Vendored package

Run `node .copilot-toolkit/install/vendor-package.mjs --ref <tag>` and commit
`.copilot-toolkit` and `.vscode/settings.json`; see
[Install as a vendored package](#install-as-a-vendored-package).

**Verify**

1. Reload VS Code.
2. Trigger a representative skill end-to-end (the consumer's repo-specific
   smoke test list, if any).
3. **Check your own instructions file for helper paths that moved.** The toolkit
   does not write to your `.github/copilot-instructions.md`, so anything you
   copied from `templates/copilot-instructions.template.md` -- or any prose or
   recipe of your own that invokes a `scripts/` helper -- keeps naming whatever
   path was current when you wrote it. For a submodule or a vendored package,
   `node .copilot-toolkit/scripts/toolkit-check.mjs` reports `Stale refs`: paths under
   `.copilot-toolkit/` that the pinned version does not have, named in your tracked markdown,
   YAML and script files up to 1 MiB, JSON config under `.vscode/` and `.github/`, and
   `package.json`. A vendored package has no `scripts/`, so run it from a toolkit checkout
   with `--consumer-root <your repo>`. It cannot see a call that still works but should
   move: in submodule mode the source `scripts/` is on disk, so also grep your repo for
   `.copilot-toolkit/scripts/` and migrate runtime calls to
   `.copilot-toolkit/build/scripts/`. Keep source
   authoring commands at source paths. Confirm each runtime helper exists and its
   options and exit codes still mean what your recipe assumes; a stale
   invocation fails at run time, and a stale one inside a gate recipe can fail
   *open*.
4. If a skill misbehaves: check the upstream changelog between the previous
   tag and the new tag, then either roll back (Scenario 4) or file an issue
   upstream.

---

## Scenario 4: Uninstall / rollback

### Submodule mode

```pwsh
git submodule deinit -f .copilot-toolkit
git rm -f .copilot-toolkit
Remove-Item -Recurse -Force .git/modules/.copilot-toolkit -ErrorAction SilentlyContinue
# Remove the toolkit discovery entries from .vscode/settings.json by hand.
git add .gitmodules .vscode/settings.json
git commit -m "Remove copilot-toolkit submodule"
```

### Plugin

Uninstall `copilot-toolkit` in the Agent Customizations editor (Plugins).

### Vendored package

Delete `.copilot-toolkit/`, remove the toolkit entries from the discovery maps
in `.vscode/settings.json` by hand, and commit. To roll back instead, vendor the
earlier tag: the script builds it and runs that tag's init.

### Rolling back to a previous tag

Submodule: `git -C .copilot-toolkit checkout vX.Y.Z-previous`, then
`git add .copilot-toolkit && git commit -m "Roll back to vX.Y.Z-previous"`.

Plugin: configure the marketplace as `test3207/agent-plugins-marketplace#<commit>`,
using the full SHA of the marketplace commit that published the wanted version
(its `plugins/copilot-toolkit/source.json` names the toolkit commit), then
reinstall. VS Code installs plugins from that exact revision.

Vendored package: run the script with the earlier tag, as above. It builds and
initializes that tag itself, so the steps below do not apply.

Checkout alone does not complete runtime rollback. Finish it
with [Build and Init](#build-and-init); the commands are repeated here because
selecting a revision can leave a newer ignored runtime active. From the consumer
root, choose by the selected target's capabilities, not by a leftover `build/`:

* **Source checkout** with `scripts/build.mjs` and `install/init.mjs`: run
  `node .copilot-toolkit/install/init.mjs --build` to build and activate that source.
* **Built package** containing its own complete `build/` and `install/`: run
  `node .copilot-toolkit/install/init.mjs` to validate it and merge discovery.
* **Historical source-only** target without build/init: do not invoke an
  unavailable entry point. Follow the target tag's own setup, then remove or disable
  only toolkit discovery entries still pointing at the newer
  `.copilot-toolkit/build/skills` and `.copilot-toolkit/build/agents` locations
  in the discovery maps.
  Preserve unrelated entries and deliberate `false` values, including disabled
  toolkit choices. Do not remove source discovery required by that target's setup.

For build/init targets, require successful init and confirm its reported
`sourceCommit` and `inputIdentity` identify the intended rollback revision and
inputs. Reload VS Code in either case and verify a representative command loads
the selected tag's runtime: built paths for build/init targets, or the target's
documented layout for historical source-only targets, never the leftover newer
runtime. Record any resulting consumer settings changes with the rollback.
An older build/init target writes `build/.github/*` discovery entries and does
not recognize the newer `build/skills` and `build/agents` entries; remove those
by hand after rolling back across this layout change.

---

## Migrating from sync mode

Sync mode is retired. It delivered a tag's source tree, which cannot be built
outside a toolkit Git checkout, so it produced no usable runtime. v0.2.0 is the
last tag that ships its installer. To leave sync mode, from the consumer root:

```pwsh
Invoke-WebRequest "https://raw.githubusercontent.com/test3207/copilot-toolkit/v0.2.0/install/sync.mjs" -OutFile sync-bootstrap.mjs
node sync-bootstrap.mjs --uninstall
Remove-Item sync-bootstrap.mjs
# Remove the toolkit discovery entries from .vscode/settings.json by hand.
git add .copilot-toolkit .vscode/settings.json
git commit -m "Remove copilot-toolkit (sync)"
```

Uninstall removes `.copilot-toolkit/`, including local edits; its ownership,
lock-path and link checks still apply. Then install the plugin, mount the
submodule or vendor the package.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `/` menu doesn't show toolkit skills after init | Build missing, settings paths wrong or window not reloaded | Verify readiness, then reload. The skills and agents discovery maps must point at `.copilot-toolkit/build/skills` and `.copilot-toolkit/build/agents`. |
| `vendor-package.mjs` stops with "local changes", "does not own" or "Git checkout" | `.copilot-toolkit/` was edited, holds other files, or is a submodule | Move your own files out and restore the package with `git checkout -- .copilot-toolkit`, then run it again. To switch from a submodule, remove the submodule first (Scenario 4). |
| `git submodule update --remote` does nothing | `.gitmodules` has no `branch` entry pinned | `git config -f .gitmodules submodule..copilot-toolkit.branch vX.Y.Z` (then commit). |
| Subagent fails with "skill file not found" | Wrong `toolkit-root` input | Pass the resolved toolkit runtime directory (`.copilot-toolkit/build`, self-hosted `build`, or the installed plugin directory); missing builds must stop, never fall back to source. |
| An Azure DevOps step stops with `ado-rest` exit code 3 or 4 | `az` is not signed in, or is signed in to a tenant other than the org's (HTTP 203 / 401) | `az login --tenant <tenantId>` for that org, then retry. |
| A `/work` Kusto query stops with `kusto-rest` exit code 3 or 4 | `az` is not signed in (3), the token was refused (HTTP 401), or the account has no access to that cluster or database (HTTP 403) | `az login --tenant <tenantId>` for the cluster's tenant, or request access, then retry. |

---

## MCP servers

The toolkit depends on no MCP server and ships no MCP configuration or tool
allowlists. Azure DevOps steps (pull requests, work items, onboarding) call ADO
REST through `scripts/ado-rest.mjs` with an `az` sign-in; GitHub steps use
`gh`. `/work` bug fixes query Kusto (Azure Data Explorer) through
`scripts/kusto-rest.mjs` with the same `az` sign-in; the cluster and database come
from the registry entry. The `ado-repo-server` / `ado-wi-server` registry fields of earlier
versions are no longer read and can be removed. A consumer-owned extension,
such as an `incident-source` file, may still use an MCP server the consumer
configures itself.
