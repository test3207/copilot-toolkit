- **`toolkit-root`**: from main agent (the value substituted into `{toolkit-root}` below)
- **`anti-patterns-file`**: `{toolkit-root}/skills/work/anti-patterns/design.md`
  (subagent loads it in its own window; main agent never reads it directly)

These subagents hold `read` and `search` only: ask them for what reading the code
shows, never to run a test, a gate or a build. Run such a command yourself and pass
in what it showed when the subagent needs it.
