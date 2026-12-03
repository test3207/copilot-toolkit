<!--
copilot-instructions.template.md (toolkit-shipped starter)

Drop this at `.github/copilot-instructions.md` in a new consumer repo, then fill in
every `{{PLACEHOLDER}}` block with your project values. Sections marked OPTIONAL
can be deleted if they don't apply.

This file is loaded into every chat as system instructions, so keep it terse.

Drift gate: the toolkit source runs `scripts/lint-public.mjs` (scans for emoji and host
markers - internal org names, GUIDs, internal PR refs; source checkout only, not in the
runtime) and ships `scripts/lint-recipes.mjs` (flags multi-step inline `pwsh`/`bash`
blocks in recipe files - the "recipe glue = Node script" rule). Keep your consumer copy
as-is - lint is intended for upstream-side
use, not consumer-side. Your consumer is the right place for your real ADO org /
tenant / GUIDs. Do NOT paste this template's filled-in version back upstream.
-->

# Copilot Instructions

## Project Scope

{{PLACEHOLDER: one-line description of what this workspace is for. e.g.
"Personal workspace for development and oncall tasks; manages multiple codebases
via submodules."}}

## Tech Stack

{{PLACEHOLDER: list languages, frameworks, CLIs the agent will encounter.
Keep generic enough that prompts don't need to re-list. Example:

- Frontend: TypeScript, React
- Backend: C#, .NET
- Tools: Node.js (ES Modules)
- CLI: git
}}

## Code Standards

- **No emojis** in committed text -- many enterprise systems (ICM, some PR review
  surfaces) reject or mangle them

## Terminal Safety

<!-- The list under Rules is the toolkit's: it copies <toolkit-root>/skills/work/rules/terminal-safety.md
     verbatim, and the toolkit's release notes say when it changes. -->

These rules reach the main agent. They do not reach a toolkit agent (an agent with its own
agent file does not receive this file); the toolkit agents that run commands read the same
list from the toolkit.

The terminal tool cannot recover from interactive prompts. A `Read-Host`, git pager,
or auth prompt = silent hang.

**Rules**:

- Always `git --no-pager <cmd>`. Never bare `git log` / `git diff` / `git show`.
- Nested pwsh: pass `-NonInteractive -NoProfile` (Read-Host then throws instead of
  pending).
- Wrap unknown-duration / external commands in `<toolkit-root>/scripts/run-safe.mjs` (hard
  timeout + closed stdin + pager defang). `<toolkit-root>` is `.copilot-toolkit/build` for a
  submodule mount or a vendored package, or the installed plugin directory (two levels above a toolkit skill's own
  directory; it holds `plugin.json` and `scripts/`).
  - Usage: `node "<toolkit-root>/scripts/run-safe.mjs" --command "<cmd>" --timeout-sec <n>`
  - Returns `124` on timeout (process killed).
  - The child shell is PowerShell 7 on Windows and `/bin/sh` on POSIX, so a command written
    in PowerShell syntax is not portable through this wrapper. On Windows it exits `2` if
    PowerShell 7 is not installed rather than falling back to Windows PowerShell 5.1.
- **No inline temp scripts -- write a `.mjs`, then run it.** Applies to BOTH committed
  recipe glue AND runtime ad-hoc / throwaway probes. If logic needs more than a single
  command (loops, JSON parsing, multi-step git, conditionals), write a Node ES-module to
  a file and run `node <file>` -- never type a multi-line `pwsh`/`bash`/`node -e` blob at
  the terminal. Multi-line inline scripts hang the terminal in three known ways:
  bracketed-paste corruption (`bash: [200~: command not found`), bash `!` history
  expansion mangling the command, and Git-Bash leading-`/` path mangling / cross-shell
  quote breakage (`pwsh -File` vs `-Command` arg binding). Node is the one runtime every
  consumer has (preflight enforces it). Single commands (`git --no-pager ...`,
  `node "<toolkit-root>/scripts/<helper>.mjs" ...`) stay inline.
- Never `Start-Sleep` to wait for a previous command -- you get auto-notified when
  it completes.
- For env-level git defang in long scripts:
  `$env:GIT_PAGER='cat'; $env:GIT_TERMINAL_PROMPT='0'`.

The toolkit ships no companion anti-pattern list. IF you keep one in user memory
(e.g. `/memories/terminal-safety.md`), it extends this section.

## Toolkit Mount

This consumer pulls reusable skills, agents, and scripts from the upstream
**copilot-toolkit**. Install channel is one of:

- **Plugin**: `copilot-toolkit` installed from the marketplace
  `test3207/agent-plugins-marketplace`. Commands carry the plugin prefix
  (`/copilot-toolkit:work`); updates come through VS Code's plugin updates.

- **Submodule (preferred)**: source sits at `.copilot-toolkit/`. Explicitly run
  `node .copilot-toolkit/install/init.mjs --build` to build the selected checkout
  and merge `.vscode/settings.json`; later source edits need an explicit rebuild.
  Runtime discovery uses:

  ```jsonc
  "chat.agentSkillsLocations": { ".copilot-toolkit/build/skills":  true },
  "chat.agentFilesLocations":  { ".copilot-toolkit/build/agents":  true }
  ```

- **Vendored package**: the built package is committed at `.copilot-toolkit/`
  (`build/` and the `install/` bootstrap) and uses the same discovery maps.
  Update it with `node .copilot-toolkit/install/vendor-package.mjs --ref <tag>`
  and commit the result; never edit the vendored files.

The runtime `.copilot-toolkit/build/` is a plugin: `plugin.json`, `skills/`,
`agents/`, `scripts/` and `templates/`. Init migrates old `build/.github/*`
discovery entries. Registry, review settings, project instructions and workflow
outputs stay in this consumer.
Reload VS Code after successful init and verify built discovery. Do not change
the caller cwd to the build directory or fall back to toolkit source paths.

Whichever channel, **never edit toolkit-shipped files directly in this consumer**.
File a PR upstream and re-pull. Consumer-only skills and agents live in paths
NOT shared with the toolkit (e.g. consumer-only `.github/skills/<my-tool>/`,
`.github/agents/`, or the repo registry).

## MCP Server Mapping

{{PLACEHOLDER: list the MCP servers wired in `.vscode/mcp.json` and what each one
is used for. The toolkit does NOT mandate any specific MCP server -- this section
is pure consumer routing data. Example shape:

| Server | Backend | Use Case |
|--------|---------|----------|
| `<name>` | `<org/project/etc>` | <one-line purpose> |
}}

## Repo Registry

The toolkit's workflows reference repos by **name only**. All repo metadata
(paths, ADO/GitHub IDs, GUIDs, build commands, ownership) lives in
`.github/prompts/workflows/registry/<repo>.md`. This is the **single boundary
seam** between generic workflow logic and consumer-specific identifiers.

When onboarding a new repo, run `/onboard-repo <repo-url>` -- the workflow
dispatches by URL pattern (ADO / GitHub / generic git) and writes the registry
entry for you. See `registry/index.md` for the lookup table and input
resolution protocol.

## ICM Integration (OPTIONAL)

If your workflow needs to parse Incident Management URLs (oncall tooling), set:

```jsonc
// .vscode/settings.json
"terminal.integrated.env.windows": {
    "ICM_HOST_PATTERN": "{{regex-fragment matching your ICM host}}"
}
// repeat for linux/osx
```

This wires `<toolkit-root>/scripts/parse-input.mjs` (toolkit-shipped) to recognize your incident
URLs without baking the host name into upstream source.

## Slash Commands

{{PLACEHOLDER: list the slash-commands this consumer exposes and their purpose.
The toolkit's slash commands are user-invocable skills (`/dep-audit`,
`/pr-review`, `/work`, `/tool-dev`, `/onboard-repo`); consumer commands are
consumer-private skills. Example:

| Command | Purpose |
|---------|---------|
| `/tool-dev` | Create, update, or review tools (skill: tool-dev) |
| `/oncall`   | Oncall incident investigation (consumer-private skill) |
| `/work`     | Daily dev with WI integration (skill: work) |
}}

**Before creating any skill**: Read `.copilot-toolkit/build/templates/template-skill/SKILL.md` first.

**Before creating any agent file**: Read `.copilot-toolkit/build/templates/_template.agent.md` first.
