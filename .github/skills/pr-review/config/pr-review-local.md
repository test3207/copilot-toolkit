# Machine-local `.github/pr-review.local/`

Loaded on demand by SKILL.md Step 0 step 6.

Machine-local, NEVER-committed preferences for the reviewed repo. Holds `config.json` with the `post-mode` and `prior-comments` keys. The folder self-ignores via its own generated `.gitignore` (`*`) -- like the `pr-review/` output tree, it needs no edit to the repo's root `.gitignore`.

```jsonc
{
  "post-mode": "confirm",      // confirm (default) | auto | skip -- gates Step 9.2 posting
  "prior-comments": "read"     // read (default) | ignore -- gates Step 2; ignore = clean mode
}
```

- Resolved in Step 0 by `scripts/pr-review-config.mjs`; precedence **CLI flag (`--auto`/`--confirm`/`--skip-post`) > `config.json` > default `confirm`**.
- What each mode does is in [steps/finalize.md](../steps/finalize.md) 9.2: `confirm` asks first, `auto` posts unattended, `skip` keeps the local `pr-comment.md` only.
- **`auto` is deliberately kept OUT of committed config** (registry entry / `.github/pr-review.json`): unattended posting to a real PR is an operator/machine trust decision, not a repo-shared property -- if it rode into the repo, every checkout would silently inherit it. So it lives only here (machine-local) or in a per-call `--auto` flag; the safe default is always `confirm`.
- `prior-comments`: precedence **CLI `--clean` / `--with-comments` > `config.json` > default `read`**. `ignore` is clean mode ([steps/prep.md](../steps/prep.md) Step 2). Unlike `auto`, it is safe to keep on: it changes what the review reads, not what it posts. A `config.json` written before this key existed reads as `read`.
- **First-run auto-init**: on an interactive run with no flag and no `config.json`, Step 0's script scaffolds this folder (defaults `confirm` and `read`), self-ignores it, and surfaces a one-time notice (the three post modes, the `auto` safety warning, and the `prior-comments` switch). Any CLI flag (`--auto` / `--confirm` / `--skip-post` / `--clean` / `--with-comments`; the unattended / CI path) writes nothing.
