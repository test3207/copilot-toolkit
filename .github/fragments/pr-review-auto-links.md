The destination platform auto-links several bare text patterns (different per host). The main agent passed you `forbiddenAutoLinkPatterns`, the path of the JSON file that lists them (see Input). Read it, and for every entry:

- Never emit text that matches `pattern` in the visible text of your section file or compact summary.
- When you would have written that pattern, use `safeReplacement` from the same row instead.

Hosts do not auto-link inside a Markdown link (its text and its URL), a bare URL, an inline code span or a fenced code block, and the Step 9.1b gate skips them too. So the head commit SHA inside a link built from `fileLinkTemplate` or `repoFileLinkTemplate` is fine; the same SHA written bare in prose is not.

Common shapes (always check your specific input list, do not memorize these):

| Pattern | Typical auto-link target | Typical safe replacement |
| --- | --- | --- |
| `#\d+` | Work item (ADO) or issue/PR (GitHub) | `[N]` for cross-finding refs; `Finding N` (no `#`) in prose |
| `@<name>` (GitHub) | User mention (sends a notification) | Write the name without `@`, or use a Markdown link to the profile |
| Bare hex `[0-9a-f]{7,40}` (GitHub) | Commit | Wrap in a Markdown link or inline-code as `` `abc1234` `` |

Safe patterns the regexes typically do NOT match (no need to escape):

- Markdown headings `# Title` (space after `#`)
- File line anchors `[Foo.ts#L42](url)` (letter prefix before digits)
- URL query parameters `?line=42` (no leading `#`)

If you are unsure whether a pattern will trigger, prefer the safe replacement — the main agent's Step 9.1b hard gate aborts the PR post on any match.
