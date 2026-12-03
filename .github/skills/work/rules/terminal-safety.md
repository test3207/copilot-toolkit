# Terminal Safety

Rules for every agent that runs terminal commands. This file owns them. The main
agent gets the same list through the consumer's `copilot-instructions.md` (the
template's Terminal Safety section copies it). A toolkit agent does not receive
that file, so a toolkit agent that can run commands reads this one before its
first command. `<toolkit-root>` below is the toolkit runtime directory the agent
was given.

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
