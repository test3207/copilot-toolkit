# Terminal Safety

Rules for every agent that runs terminal commands. The main agent gets the same
list through the consumer's `copilot-instructions.md` (the build writes the same
text into the template's Terminal Safety section). A toolkit agent does not receive
that file, so a toolkit agent that can run commands reads this one before its
first command. `<toolkit-root>` below is the toolkit runtime directory the agent
was given.

<!-- include: terminal-safety-rules.md -->
