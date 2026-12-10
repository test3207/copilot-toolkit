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
| `.github/fragments/` | Text that several shipped files must carry in full, kept once. A shipped Markdown file names one on a line of its own, `<!-- include: <name>.md -->`, and the build writes the fragment there; see Contributing. Fragments do not ship. |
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

Before pushing a change, run the three gates and the tests listed under
[Contributing](#contributing).

The toolkit depends on no MCP server: Azure DevOps steps use `az` and REST, GitHub
steps use `gh`; see [INSTALL.md](INSTALL.md#mcp-servers).

## Consume from another repo

Three install channels: a **plugin** from the marketplace
`test3207/agent-plugins-marketplace`, a **submodule** at `.copilot-toolkit/`, or a
**vendored package** committed to the consumer repository.
[`INSTALL.md`](INSTALL.md) compares them (which one pins a version, which one
needs a build) and gives the scenarios (fresh consumer, existing consumer,
upgrade, uninstall and rollback) with exact commands and verification steps.
Sync mode is retired; see
[Migrating from sync mode](INSTALL.md#migrating-from-sync-mode).

A submodule or a vendored package is set up with [shared init](INSTALL.md#build-and-init),
which also migrates discovery settings. The
[`install/settings-snippet.jsonc`](install/settings-snippet.jsonc) artifact is
reference-only, not a copy-paste migration procedure.

## Versioning

Tags are SemVer, and `plugin.json` carries the same version. Submodule
consumers pin a tag (`git submodule add -b vX.Y.Z`) and vendored consumers vendor
one (`--ref vX.Y.Z`); both bump explicitly. Plugin consumers receive the version
published to the marketplace.

## Baseline models

The skills and agents are written and tested against two models: Claude Opus 5.5 and
GPT-6.2 Astra. Before a tag, each of them runs one real `/pr-review` and one real `/work` on
a release-candidate runtime. Every fix those runs lead to is reviewed with `/pr-review`, and
the final runtime reviews the release PR itself. Other models may work but are untested.
Agents inherit the caller's model ([subagent-design.md](.github/skills/tool-dev/subagent-design.md)).

## Contributing

PRs welcome. Every PR that touches `.github/skills/`, `.github/agents/`,
`scripts/`, `install/`, or any root markdown must:

1. Pass the three gates, each run as a separate command so no exit code masks another, each
   with exit `0`:
   - `node scripts/lint-public.mjs --path .github,scripts,templates,install,INSTALL.md,README.md,plugin.json`:
     a hit is a host-marker leak to sanitize or an emoji to remove. Its `--exclude` switch is
     for documented exceptions only; never use it to silence a real leak.
   - `node scripts/lint-recipes.mjs .github`: a hit is a multi-step inline `pwsh`/`bash` block
     in a recipe file, which must move to a `scripts/<name>.mjs` (tool-dev's "recipe glue =
     Node script" rule).
   - `node scripts/lint-links.mjs`: every markdown link target and toolkit path exists, a
     relative link in a shipped file lands on a shipped file, and a `{toolkit-root}/` path
     names a shipped file.
2. Keep documentation generic (placeholder org / repo / tenant names).
3. Update the relevant `SKILL.md` if behavior changes.
4. State a fact once. Where the reader can open another file, point to it. Where it cannot (a
   dispatched agent file, the consumer template, a skill's Step 0 before it has located the
   runtime), put the text in `.github/fragments/<name>.md`,
   list it in `fragmentFiles` in `scripts/build.mjs`, and include it. A fragment holds no relative
   link (it lands in files in different directories) and includes no other fragment; the build
   fails on an unknown, nested or unused fragment, and provenance marks each file it wrote one
   into as `generated`. Text after the marker on the include line is a note for a reader of the
   unbuilt source, and the build drops it with the line: a skill's Step 0 include carries the
   not-built STOP there, since that source copy is what a checkout without a build would load.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the three gates, the build
(`node scripts/build.mjs`) and the tests (`node --test install/init.test.mjs scripts/build.test.mjs scripts/preflight.test.mjs scripts/helpers.test.mjs`)
on Windows and Linux for every pull request and every push to `main`.

See [`templates/template-skill/SKILL.md`](templates/template-skill/SKILL.md) and
[`templates/_template.agent.md`](templates/_template.agent.md) for the
conventions to follow when authoring new skills and agents.
