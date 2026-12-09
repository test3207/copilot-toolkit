# Analysis rules: depth and subagent fidelity

Read at feature.md §2.1 / bugfix.md §2.1, before recording the depth. The
MANDATORY table in SKILL.md says what each depth dispatches; this file owns how a
recorded depth may change and how confirm-gate artifacts cite the subagents.

## Classification is sticky

Once a phase's depth is recorded (feature.md §2.1 / bugfix.md §2.1), it MUST NOT
be silently downgraded to skip the corresponding subagent dispatch:

- Medium → Light, Standard → Light, Full → Medium, Deep → Standard: each requires
  an **explicit user-visible note** of the form "downgrading <phase> from <X> to
  <Y> because <reason>" plus **explicit user agreement** before proceeding.
- "It turns out to be simpler than I first thought" is the most common rationalisation
  for an unsafe downgrade. Under context pressure, what looks simple to the main
  agent is usually a missed seam the subagent would have found.
- Upgrading (Light → Medium, Medium → Full, etc.) is always free and does not
  require permission — escalate without asking. Past a depth the request fixes,
  name the reason (next bullet).
- **A depth the request fixes** (the user, or a caller that started this run, says
  for example "at Medium"; Medium and Standard, Full and Deep are the same level in
  the two tables) is the recorded depth, whatever §2.1 gives: an outside
  instruction overrides the table, in either direction, except that it cannot make
  Light a change §2.1 rates above Light (Light skips the spec, the implementer and
  closure validation; that stays a downgrade under the rule above). Where the two
  differ, say so in one line at the classification and again at the confirm gate
  ("§2.1 gives Full; running at Medium as the request fixes"). The rules above then
  apply to the fixed depth; an upgrade past it names a reason the request could not
  have weighed, and "§2.1 gives more" is not one.

Self-check: if your next planned action is "inline edit because actually this is
Light", and the recorded classification is not Light, **STOP** and either dispatch
the subagent the recorded depth requires, or surface the downgrade request to the
user with reason.

## Subagent fidelity

<!-- layer 4 (toolkit #24): assembled artifacts cite the subagent that supports them. This section owns the rule; the phase files point here. -->

At any depth that dispatched subagents (Medium / Full / Standard / Deep), each
artifact the main agent presents at a confirm gate must either (a) cite a specific
section of a subagent's return that supports it (e.g. `architect-explorer
§Touch-points row 2`, `rca-tracer §Call-chain frame 3`, `impact-tracer §Regression
row 4`), or (b) be explicitly marked `main-agent addition: <reason>` when you add a
point the subagent did not raise. Silent divergence between subagent findings and
your assembled artifacts is the #1 way a design or an RCA drifts back to your own
guess about the codebase. If you cannot cite a subagent source for a point, you have
not yet earned the right to assert it: re-dispatch with a narrower question, or ask
the user.
