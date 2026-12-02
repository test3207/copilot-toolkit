# Installing copilot-toolkit in a consumer repo

This toolkit ships as a content overlay mounted at `.copilot-toolkit/` in the
consumer's working tree. Two mount modes are supported:

| Mode | Update mechanism | When to pick |
| --- | --- | --- |
| **Submodule** | Explicit Git revision selection, followed by explicit build/init | Default for source maintainers. Source changes do not change the active runtime until a successful build. |
| **Sync** | `node .copilot-toolkit/install/sync.mjs --tag vX.Y.Z` | Consumer can't use submodules (policy, monorepo, etc.) or wants explicit per-tag opt-in with no transitive git surface. |

Both modes share:

* Mount path: `.copilot-toolkit/` (relative to consumer repo root).
* Settings snippet: `.vscode/settings.json` entries in
  [`install/settings-snippet.jsonc`](install/settings-snippet.jsonc).
* Discovery: VS Code Copilot Chat picks up `.copilot-toolkit/build/skills/`
  and `.copilot-toolkit/build/agents/` via those settings. The toolkit's
  slash commands (`/work`, `/pr-review`, `/dep-audit`, `/tool-dev`,
  `/onboard-repo`) are user-invocable skills; no prompt files are shipped.

The consumer's own `.github/skills/`, `.github/agents/`, and
`.github/prompts/` keep working via VS Code's default discovery -- nothing in
this toolkit clobbers them.

Where a release tag belongs, this document writes a placeholder -- usually
`<tag>`, sometimes `vX.Y.Z`. Pick a real tag from
[Releases](https://github.com/test3207/copilot-toolkit/releases) and substitute
it. No specific version is named anywhere here, so there is nothing to go stale.

If a workflow you plan to use needs an MCP server, read **MCP servers** below.

## Build and Init

Node 24 LTS or newer is required. A source checkout and a minimal runtime
package are different inputs:

| Selected input | Command from consumer root | Result |
| --- | --- | --- |
| Source Git checkout containing the builder | `node .copilot-toolkit/install/init.mjs --build` | Snapshot current inputs, validate a complete candidate, activate it, merge discovery. No Git advancement. |
| Already built package containing `build/` and `install/` | `node .copilot-toolkit/install/init.mjs` | Validate existing bytes and merge discovery; no builder, Git checkout or npm dependency needed. |
| Historical or source-only sync tag | Follow that tag's setup | Acquisition alone is not ready. Do not attribute a source build to the consumer's Git checkout. |

Use `--consumer-root <path>` when invoking from another directory. The toolkit
mount comes from the entry script's location; the consumer comes from this flag
or the caller's cwd. Registry, review configuration, instructions, worktrees,
metrics and scratch output remain consumer-owned. Init never copies a project
instruction template automatically or modifies user-profile settings.

For self-hosting, run `node install/init.mjs --build` from the toolkit checkout.
Discovery uses `build/skills` and `build/agents` and explicitly disables the
matching source locations. For a later explicit rebuild without settings changes, run
`node scripts/build.mjs` from the source checkout. It does not fetch or update
Git, and it copies declared working-tree buffers byte-for-byte. The finite
declaration is in `install/runtime.mjs`; a newly required runtime resource must
be declared there and in the independent expected-set test. Build-only inputs
are declared separately in `scripts/build.mjs`.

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
each within a 15-second budget. Missing task-specific tools/authentication and
unverified endpoint/proxy reachability warn rather than gate all tools. No
software installation, login, token printing or remote-update probe is performed.

Reload VS Code after initialization. Verify the ignored build is explicitly
discovered, source discovery is excluded, and a representative command loads
the built path. Filesystem validation is not editor acceptance. Release-asset
delivery remains planned; the plugin marketplace below is the published channel.

## Install as a plugin

The built runtime is also a Copilot agent plugin, so it can be installed
without a workspace mount:

1. Add the marketplace `test3207/agent-plugins-marketplace`, either in the
   `chat.plugins.marketplaces` setting or through the Agent Customizations editor.
2. Install `copilot-toolkit` from that marketplace.
3. Invoke commands with the plugin prefix: `/copilot-toolkit:work`,
   `/copilot-toolkit:pr-review` and so on.

The consumer registry (`.github/prompts/workflows/registry/`), review settings,
project instructions and workflow outputs still live in the workspace. Use one
channel per workspace: with a workspace mount also enabled, VS Code 1.148 lists
only the plugin copy of the skills, so the mount's local build is ignored.

---

## Scenario 1: Fresh consumer + submodule (recommended)

A new repo with no existing copilot toolkit config.

**Prereqs**

* Consumer repo is a git repo with an unmodified `.vscode/settings.json`
  (or none).
* Git 2.29+ and PowerShell 7 (`pwsh`) on PATH.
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

## Scenario 2: Fresh consumer + sync

Same shape as Scenario 1, but no submodule -- consumer commits the synced
files directly. Updates require re-running the sync script. Sync still delivers
the selected Git tag's source tree, not a built Release bundle.

**Prereqs**

* Git 2.29+ and Node.js 24+ on PATH. Use a supported LTS release; Node 24 LTS
  is recommended. Sync now uses Git's explicit object-format
  initialization to match the source's SHA-1 or SHA-256 format, independent of
  inherited defaults. The standalone installer uses only Node built-ins;
  it needs no npm install, companion files, PowerShell, Bash, or hash utility.
* Consumer accepts that `.copilot-toolkit/` content is checked in to the
  consumer repo (increases repo size, but avoids submodule UX).

**Steps** (run from the consumer repo root)

Download a single [`install/sync.mjs`](install/sync.mjs) from a modern tag
containing that file. Set `<bootstrap-tag>` to that tag, independently of the
`<tag>` you want to install. Older target tags do not contain the Node entry
point, but the modern bootstrap can still install them. Download through your
browser or use either acquisition recipe below; the installer itself runs in
any shell and resolves its destination from the current directory.

```pwsh
# 1. Download a modern standalone bootstrap; the target tag can be older.
$bootstrapTag = '<bootstrap-tag>'
$tag = '<tag>'
Invoke-WebRequest "https://raw.githubusercontent.com/test3207/copilot-toolkit/$bootstrapTag/install/sync.mjs" -OutFile sync-bootstrap.mjs

# 2. Run it. Populates .copilot-toolkit/ and writes .copilot-toolkit/.sync-lock.
node sync-bootstrap.mjs --tag $tag

# 3. Acquisition is complete, not runtime initialization.
# Follow the selected tag's setup. Only a built package can use ordinary init.
# Source-only historical tags retain their legacy setup instructions.

# 5. Commit everything.
Remove-Item sync-bootstrap.mjs
git add .copilot-toolkit
git commit -m "Add copilot-toolkit (sync mode, <tag>)"
```

Bash acquisition and execution equivalent (Linux / macOS):

```bash
bootstrap_tag='<bootstrap-tag>'
tag='<tag>'
curl -fsSL "https://raw.githubusercontent.com/test3207/copilot-toolkit/$bootstrap_tag/install/sync.mjs" -o sync-bootstrap.mjs
node sync-bootstrap.mjs --tag "$tag"
rm sync-bootstrap.mjs
```

Project instructions and registry setup remain consumer-owned. When the selected
package actually includes a complete built runtime, ordinary init performs the
discovery handoff described above. Source-only sync does not produce that package,
and init never silently imports authoring code or builds using a parent checkout.

### Sync safety and compatibility

* `--repo <url-or-path>` selects another Git upstream. `--tag vX.Y.Z` is explicit
  and must name a tag, not a same-named branch. Exit codes: `0` success,
  `1` operational failure, `2` invalid invocation. Use `--help` for syntax.
* The existing `.sync-lock` metadata and SHA-256 manifest format is retained,
  including support for LF, CRLF and BOM locks. New manifests include `.github`,
  dotfiles and Windows-hidden ordinary files, but not root `.git` or the lock
  itself. A legacy root-lock self-entry is ignored.
* Initial files preserve raw Git blob bytes and POSIX executable modes. Source
  or global attributes and checkout filters do not transform the payload; the
  root lock is generated separately. Later consumer Git checkouts may convert
  text line endings. Sync accepts a pure LF/CRLF difference only when the
  alternate bytes match the original lock hash and consumer Git rules establish
  text conversion. Git-clean status alone is not proof; binary, `-text`, filter
  and encoding transformations remain protected, without executing filters.
* Tracked edits refuse sync unless `--force` is supplied. Explicit uninstall
  removes edited tracked files without `--force`. Missing tracked files warn
  and are restored by sync. Untracked additions can be removed
  by replacement. Older installers omitted some hidden files from their locks;
  those unlisted files cannot be protected from edits on the first migration.
* Git checkouts, registered submodules, linked mounts, nonempty unmanaged
  directories and malformed locks are refused even with `--force`. Unsupported
  links or special files in either tree also fail before activation. Consumer
  configuration and Git state are never changed by the installer.
* Filesystem-equivalent file and directory prefixes are checked before payload
  writes, with the same policy for manifest paths and submodule ownership.
  Windows checks case equivalence. macOS conservatively treats case and Unicode
  normalization variants as equivalent, which can refuse otherwise valid paths
  on case-sensitive volumes. Linux names remain case-sensitive.
* Source paths must be valid UTF-8. Invalid byte names (possible on POSIX) are
  rejected before any payload writes, not silently renamed. A valid UTF-8
  U+FFFD is allowed. U+2028/U+2029 are supported in upstream `--repo` metadata,
  but remain unsupported in payload paths.
* Raw materialization, manifest and lock finish in a same-volume staging directory before
  activation. The old tree stays in a backup until activation succeeds and is
  restored if activation fails. Cleanup or restoration failures return `1` and
  report retained paths; the output states when a new installation is already
  active. Inspect those paths before manual recovery or cleanup. This is not
  crash-proof atomicity and does not support concurrent sync operations.

**Verify**: same as Scenario 1.

---

## Scenario 3: Existing consumer with custom root instruction + submodule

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
#    consumers (see Scenarios 1 + 2), but never writes to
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

## Scenario 4: Existing consumer + sync

As Scenario 3, but mount via sync instead of submodule.

**Steps**

```pwsh
$bootstrapTag = '<bootstrap-tag>'
$tag = '<tag>'
Invoke-WebRequest "https://raw.githubusercontent.com/test3207/copilot-toolkit/$bootstrapTag/install/sync.mjs" -OutFile sync-bootstrap.mjs
node sync-bootstrap.mjs --tag $tag
Remove-Item sync-bootstrap.mjs

# Acquisition only: follow the selected tag's build/init or historical setup.

git add .copilot-toolkit .vscode/settings.json
git commit -m "Mount copilot-toolkit (sync, <tag>)"
```

**Verify**: same as Scenario 3.

---

## Scenario 5: Upgrade to a newer release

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

### Sync mode

```pwsh
# Use the installed Node entry point when the current tag contains it.
node .copilot-toolkit/install/sync.mjs --tag <tag>

# The script will REFUSE if it detects local edits inside .copilot-toolkit/.
# To override (and discard those edits), add --force.

git add .copilot-toolkit
git commit -m "Sync copilot-toolkit -> <tag>"
```

If the current tag predates the Node entry point, re-download a modern bootstrap
as in Scenario 2 and run `node sync-bootstrap.mjs --tag <tag>` instead. Use the
same approach to select newer installer behavior independently of the target tag.

After selecting a source checkout with the builder, explicitly run
`node .copilot-toolkit/install/init.mjs --build`. For a complete built package,
run ordinary init instead. Historical source-only sync tags retain their own
setup. Neither updating a submodule nor successful sync activates a new runtime
through this shared build/init lifecycle automatically.

**Verify (both modes)**

1. Reload VS Code.
2. Trigger a representative skill end-to-end (the consumer's repo-specific
   smoke test list, if any).
3. **Check your own instructions file for helper paths that moved.** The toolkit
   does not write to your `.github/copilot-instructions.md`, so anything you
   copied from `templates/copilot-instructions.template.md` -- or any prose or
   recipe of your own that invokes a `scripts/` helper -- keeps naming whatever
   path was current when you wrote it. Grep your repo for `.copilot-toolkit/scripts/`
  and migrate runtime calls to `.copilot-toolkit/build/scripts/`. Keep source
  authoring commands at source paths. Confirm each runtime helper exists and its
   options and exit codes still mean what your recipe assumes; a stale
   invocation fails at run time, and a stale one inside a gate recipe can fail
   *open*.
4. If a skill misbehaves: check the upstream changelog between the previous
   tag and the new tag, then either roll back (Scenario 6) or file an issue
   upstream.

---

## Scenario 6: Uninstall / rollback

### Submodule mode

```pwsh
git submodule deinit -f .copilot-toolkit
git rm -f .copilot-toolkit
Remove-Item -Recurse -Force .git/modules/.copilot-toolkit -ErrorAction SilentlyContinue
# Remove the toolkit discovery entries from .vscode/settings.json by hand.
git add .gitmodules .vscode/settings.json
git commit -m "Remove copilot-toolkit submodule"
```

### Sync mode

```pwsh
node .copilot-toolkit/install/sync.mjs --uninstall
# Remove the toolkit discovery entries from .vscode/settings.json by hand.
git add .copilot-toolkit .vscode/settings.json
git commit -m "Remove copilot-toolkit (sync)"
```

For an older tag, use the standalone bootstrap from Scenario 2:
`node sync-bootstrap.mjs --uninstall`. It also allows repeated uninstall after
the mount is absent. Explicit uninstall removes local edits without `--force`;
ownership, lock-path and link checks still apply, even with `--force`.

### Rolling back to a previous tag

* Submodule: `git -C .copilot-toolkit checkout vX.Y.Z-previous`, then
  `git add .copilot-toolkit && git commit -m "Roll back to vX.Y.Z-previous"`.
* Sync: keep a modern bootstrap **outside** `.copilot-toolkit/` before rollback.
  Download it as in Scenario 2, or copy the installed Node entry point to
  `sync-bootstrap.mjs` if it exists. Run
  `node sync-bootstrap.mjs --tag <previous-tag>` (a real `vX.Y.Z` tag); add
  `--force` only to discard tracked edits. An older target can remove the newer
  installed entry point, so retain this bootstrap for later sync or uninstall.

Checkout or sync alone does not complete runtime rollback. Finish both modes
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

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `/` menu doesn't show toolkit skills after init | Build missing, settings paths wrong or window not reloaded | Verify readiness, then reload. The skills and agents discovery maps must point at `.copilot-toolkit/build/skills` and `.copilot-toolkit/build/agents`. |
| `git submodule update --remote` does nothing | `.gitmodules` has no `branch` entry pinned | `git config -f .gitmodules submodule..copilot-toolkit.branch vX.Y.Z` (then commit). |
| `node .copilot-toolkit/install/sync.mjs --tag vX.Y.Z` refuses with "Local edits detected" | One or more files inside `.copilot-toolkit/` differ from the previously-synced manifest (`.copilot-toolkit/.sync-lock`) beyond permitted text newline equivalence | Either restore the file to its upstream content, or add `--force` to overwrite and discard the local edit. Never edit files inside `.copilot-toolkit/` -- propose the change upstream instead. |
| Subagent fails with "skill file not found" | Wrong `toolkit-root` input | Pass the resolved toolkit runtime directory (`.copilot-toolkit/build`, self-hosted `build`, or the installed plugin directory); missing builds must stop, never fall back to source. |
| Toolkit slash command (`/pr-review`, `/work`, etc.) starts but no MCP tools fire | The registry names an MCP server the session does not have | Configure that server for the session and use its actual name in the registry entry (see **MCP servers** below). |

---

## MCP servers

The toolkit ships no MCP configuration and no tool allowlists. Workflows that
call an MCP server (for example ADO work items or a Kusto source) take the
server name from the consumer registry: `ado-repo-server` / `ado-wi-server` in
`.github/prompts/workflows/registry/<repo>.md`. Configure that server for the
session yourself and record its actual name in the registry entry; the name
can differ per repo. When a required tool is unavailable, the workflow stops
and names it.
