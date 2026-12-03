# copilot-toolkit

Reusable VS Code Copilot skills, agents, and helper scripts. Generic by design;
host-specific routing (ADO org, ICM tenant, kusto cluster) stays in each
consumer's repo, never in this toolkit.

License: MIT.

## What's in here

| Path | Purpose |
| --- | --- |
| `.github/skills/<tool>/SKILL.md` | Skill authoring source; execution uses the explicit build under `build/skills/`. The slash commands `/dep-audit`, `/pr-review`, `/work`, `/tool-dev` and `/onboard-repo` are user-invocable skills that resolve their own input; no prompt files are shipped. |
| `.github/agents/<name>.agent.md` | Subagent authoring source; execution uses `build/agents/`. Outside a `.github/agents` folder VS Code only discovers `*.agent.md`, so keep the suffix. |
| `plugin.json` | Plugin manifest, copied to `build/plugin.json`. |
| `scripts/` | Helper scripts, all Node. The gates are `lint-public.mjs`, `lint-recipes.mjs` and `lint-links.mjs`; see Contributing. |
| `templates/` | Starter files (`template-skill/`, `_template.agent.md`, `copilot-instructions.template.md`). |
| `install/` | Shared init (`init.mjs`), package validation and activation (`runtime.mjs`), pinned JSONC parser, and tests. See `INSTALL.md`. |
| `build/` | Locally ignored, validated runtime snapshot with raw-byte provenance. It is a plugin: `plugin.json`, `skills/`, `agents/`, `scripts/` and `templates/`. No source fallback. |

## Self-bootstrap (dev loop for skill / agent authors)

Clone this repo and open it in VS Code:

```pwsh
git clone https://github.com/test3207/copilot-toolkit.git
cd copilot-toolkit
code .
```

From the checkout root, explicitly build and initialize:

```sh
node install/init.mjs --build
```

This builds the current working-tree inputs without advancing Git, then merges
workspace discovery to `build/skills` and `build/agents`, migrating old
`build/.github/*` entries. Self-hosting disables the corresponding
source locations to avoid duplicate discovery. Reload VS Code and verify the
loaded skill path is in `build/`. After source edits, explicitly run
`node scripts/build.mjs` again; edits do not change the active runtime until a
successful build. There is no watcher or automatic fetch/update.

Before pushing a change, run the drift gate to catch any private /
host-specific identifiers or emoji that snuck in:

```pwsh
node scripts/lint-public.mjs --path .github,scripts,templates,install,INSTALL.md,README.md,plugin.json
```

```pwsh
node scripts/lint-recipes.mjs
```

```pwsh
node scripts/lint-links.mjs
```

Run each as a separate command (so no exit code masks another); each must exit `0`.
`lint-public.mjs` output = a host-marker leak to sanitize or an emoji to remove; `lint-recipes.mjs` output = a
multi-step inline `pwsh`/`bash` block in a recipe file that
must move to a `scripts/<name>.mjs` (tool-dev's "recipe glue = Node script" rule);
`lint-links.mjs` output = a markdown link or toolkit path naming a file that does not exist
(or, for `{toolkit-root}/...`, does not ship).
The `--exclude` switch exists for documented exceptions only -- never use it to
silence a real leak.

The toolkit depends on no MCP server: Azure DevOps steps use `az` and REST, GitHub
steps use `gh`; see [INSTALL.md](INSTALL.md#mcp-servers).

## Consume from another repo

Three install channels:

* **Plugin** -- install `copilot-toolkit` from the marketplace
  `test3207/agent-plugins-marketplace`; see
  [Install as a plugin](INSTALL.md#install-as-a-plugin). No mount and no build,
  but the install is per user, so a repository cannot pin its version.
* **Submodule** -- mount at `.copilot-toolkit/` as a git submodule, pin to a
  tag, and build the runtime with shared init. Node 24+ (LTS recommended).
* **Vendored package** -- `install/vendor-package.mjs --ref <tag>` builds a tag
  and writes the package to `.copilot-toolkit/` for you to commit; every clone
  has that exact version with no build. See
  [Install as a vendored package](INSTALL.md#install-as-a-vendored-package).

Sync mode is retired; see
[Migrating from sync mode](INSTALL.md#migrating-from-sync-mode).

See [`INSTALL.md`](INSTALL.md) for the scenarios (fresh consumer, existing
consumer, upgrade, uninstall and rollback) with exact commands and
verification steps. Use [shared init](INSTALL.md#build-and-init)
for setup and discovery migration. The
[`install/settings-snippet.jsonc`](install/settings-snippet.jsonc) artifact is
reference-only, not a copy-paste migration procedure.

Short version (submodule mode) -- pick a tag from
[Releases](https://github.com/test3207/copilot-toolkit/releases):

```pwsh
git submodule add -b <tag> https://github.com/test3207/copilot-toolkit.git .copilot-toolkit
```

For a source checkout containing the builder, initialize from the consumer root:

```sh
node .copilot-toolkit/install/init.mjs --build
```

For an already built minimal package, omit `--build`. Ordinary init validates
the selected package and merges JSONC settings without requiring Git, source,
npm or user-profile changes. Historical source tags use their own setup. See
[INSTALL.md](INSTALL.md#build-and-init) for the lifecycle.

Reload the VS Code window. Built toolkit skills and agents coexist with the
consumer's own `.github/skills/` and `.github/agents/` — with one caveat: two files of the same kind declaring the
same `name:` have
no defined precedence, so if you keep a local copy of something the toolkit also
ships, delete your copy. See INSTALL.md, Upgrade.

## Versioning

Tags are SemVer, and `plugin.json` carries the same version. Submodule
consumers pin a tag (`git submodule add -b vX.Y.Z`) and vendored consumers vendor
one (`--ref vX.Y.Z`); both bump explicitly. Plugin consumers receive the version
published to the marketplace.

## Contributing

PRs welcome. Every PR that touches `.github/skills/`, `.github/agents/`,
`scripts/`, `install/`, or any root markdown must:

1. Pass `node scripts/lint-public.mjs --path .github,scripts,templates,install,INSTALL.md,README.md,plugin.json`
   (exit `0`, no `--exclude`) AND `node scripts/lint-recipes.mjs` (exit `0`) — the latter
   fails on multi-step inline `pwsh`/`bash` in recipe files ("recipe glue = Node script" rule).
   Also pass `node scripts/lint-links.mjs` (exit `0`): every markdown link target and toolkit
   path exists, a relative link in a shipped file lands on a shipped file, and a
   `{toolkit-root}/` path names a shipped file.
2. Keep documentation generic (placeholder org / repo / tenant names).
3. Update the relevant `SKILL.md` if behavior changes.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the three gates, the build
(`node scripts/build.mjs`) and the tests (`node --test install/init.test.mjs scripts/build.test.mjs scripts/preflight.test.mjs scripts/helpers.test.mjs`)
on Windows and Linux for every pull request and every push to `main`.

See [`templates/template-skill/SKILL.md`](templates/template-skill/SKILL.md) and
[`templates/_template.agent.md`](templates/_template.agent.md) for the
conventions to follow when authoring new skills and agents.
