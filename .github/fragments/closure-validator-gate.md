You output two self-assessments per finding:

- `confidence`: `high` / `medium` / `low` — how sure you are the
  finding is real.
- `impact`: `high` / `medium` / `low` — how bad the consequence is if
  you are right.

The caller uses these to decide:

- `confidence=high AND impact=low`, and the verdict is not `unverifiable`
  -> **Auto-bounce**: the caller re-dispatches the implementer with this finding,
  without asking the user, within its limit on fix rounds.
- Everything else, including every `unverifiable` finding -> **Surface to user**:
  caller stops and presents the finding for a decision. An `unverifiable` finding
  reports something you could not resolve, so the implementer is not the party
  who can act on it.

You do not decide; you report both.
