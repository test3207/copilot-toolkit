#!/usr/bin/env node
// pr-review-assemble.mjs -- deterministic OUTPUT-tree glue for pr-review (Steps 5, 9.1, 9.1b, provider comment).
//
// The review workflow produces its artifacts under the self-ignored pr-review/{repo}/{prId}/ tree:
// per-section files, the concatenated review.md, and the curated pr-comment.md. Building and
// verifying those is deterministic multi-step glue (glob + sort + trim + join + regex gate) -- exactly
// the "recipe glue = Node script, not inline shell" rule -- so it lives here instead of inline pwsh.
// LLM judgment (what to write in a section, how to fix a flagged link) stays in the markdown workflow.
//
// All paths resolve from the node process cwd (= workspace root), matching pr-review-worktree.mjs.
// Reads that carry host/agent-provided strings (model name, provider link patterns) take a JSON file
// path, never a CLI string, so a value with spaces/parens/regex never hits shell quoting.
//
// Usage:
//   init     --repo <name> --pr-id <id>                          # Step 5: create + clean sections/, drop earlier outputs
//   patterns --repo <name> --pr-id <id> --provider <md-file>     # Step 5: provider's autoLinkForbiddenPatterns table -> link-patterns.json
//   review   --repo <name> --pr-id <id>                          # Step 9.1: concat sections/*.md -> review.md
//   comment  --repo <name> --pr-id <id> --meta <json-file>       # provider: build curated pr-comment.md
//   lint     --repo <name> --pr-id <id> [--patterns <json-file>] # Step 9.1b: check prose outside code and HTML comments; default link-patterns.json
//
// --meta json:     { "model": "...",                         // "" or absent = no model named; the header drops the parentheses
//                    "tool": "pr-review", "version": "vX.Y.Z",
//                    "verdict": "Approve with Comments",    // optional; else parsed from 05-tldr.md's **Verdict: ...**
//                    "collapse": ["intent","design","validation"], // optional; omit = collapse ALL present curated sections; [] = render flat (no <details>)
//                    "wrap": true }                          // optional; outer whole-comment <details open> (one togglable block per review round); default true
// --patterns json: [ { "pattern": "<regex>", "autoLinksTo": "...", "safeReplacement": "..." }, ... ]
//                  the file the patterns command writes, which lint reads when --patterns is left out;
//                  lint refuses a missing or empty file and an entry whose pattern is not a valid regex.
//
// The patterns command reads the table format that pr-review's providers/_index.md states under
// "Standard autoLinkForbiddenPatterns entry", and exits 1 on any table that format does not allow.
//
// stdout = one JSON object. Exit: 0 = ok; 1 = usage/precondition error; 3 = lint found violations (STOP).

import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';
import { firstCodeSpan, scanMarkdown, tableCells, tableRow } from './markdown-code.mjs';

function fail(code, message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(code);
}

let cli;
try {
  cli = parseCli(process.argv.slice(2), {
    options: {
      repo: { type: 'string' }, 'pr-id': { type: 'string' }, meta: { type: 'string' }, patterns: { type: 'string' }, provider: { type: 'string' },
    },
    positionals: [0, 1],
  });
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  fail(1, error.message);
}
const arg = (flag, def) => cli.values[flag.slice(2)] || def;
const command = cli.positionals[0];
const repo = arg('--repo');
const prId = arg('--pr-id');

if (!command || !['init', 'patterns', 'review', 'comment', 'lint'].includes(command)) {
  fail(1, 'first arg must be "init", "patterns", "review", "comment", or "lint"');
}
if (!repo || !prId) {
  fail(1, '--repo and --pr-id are required');
}

const base = resolve(process.cwd(), 'pr-review', repo, prId);
const sectionsDir = join(base, 'sections');

// Get-Content -Raw then TrimEnd("`r","`n") -- strip only trailing CR/LF, keep inner content.
function readTrim(p) {
  return readFileSync(p, 'utf8').replace(/[\r\n]+$/, '');
}

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

// Escape the few chars that would break HTML when a label/verdict is dropped inside <summary>.
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Pull the verdict out of 05-tldr.md's "**Verdict: Approve with Comments**" line for the outer summary.
function parseVerdict(tldr) {
  const m = /\*\*Verdict:\s*([^*]+?)\s*\*\*/.exec(tldr);
  return m ? m[1].trim() : '';
}

// The rows of the provider's autoLinkForbiddenPatterns table (format in providers/_index.md). Throws on any
// table the gate could not trust, so a malformed provider stops Step 5 instead of weakening the gate.
function readLinkPatterns(text) {
  const lines = text.split(/\r\n|\r|\n/);
  // In the scanned prose, fenced code and HTML comments are blank: a heading must be there and a row
  // must not be blank there, so a commented-out or fenced table never counts. Cells come from the lines.
  const { prose } = scanMarkdown(lines);
  const start = prose.findIndex((ln) => /^ {0,3}##[ \t]+autoLinkForbiddenPatterns[ \t#]*$/.test(ln));
  if (start === -1) throw new Error('no "## autoLinkForbiddenPatterns" section');
  let end = prose.findIndex((ln, i) => i > start && /^ {0,3}#{1,2}(?:[ \t]|$)/.test(ln));
  if (end === -1) end = lines.length;
  const isRow = (i) => i < end && tableRow.test(lines[i]) && prose[i].trim() !== '';
  const cells = (i) => {
    const split = tableCells(lines[i].trim()).slice(1);
    if (split.length > 1 && split.at(-1) === '') split.pop();
    return split.map((cell) => cell.replace(/\\\|/g, '|').trim());
  };
  let header = start + 1;
  while (header < end && !(isRow(header) && isRow(header + 1) && cells(header + 1).every((c) => /^:?-+:?$/.test(c)))) header++;
  if (header === end) throw new Error('the autoLinkForbiddenPatterns section has no table');
  const names = cells(header);
  const expected = [/^pattern\b/i, /^auto-links to\b/i, /^safe replacement\b/i];
  if (names.length !== 3 || cells(header + 1).length !== 3 || !expected.every((re, k) => re.test(names[k]))) {
    throw new Error(`line ${header + 1}: the table needs the columns Pattern, Auto-links to, Safe replacement, found: ${names.join(' | ')}`);
  }
  const rows = [];
  for (let i = header + 2; isRow(i); i++) {
    const row = cells(i);
    if (row.length !== 3) throw new Error(`line ${i + 1}: ${row.length} cells, not 3 (write a | inside a cell as \\|)`);
    const pattern = firstCodeSpan(row[0]);
    if (!pattern) throw new Error(`line ${i + 1}: the Pattern cell has no code span holding the regex`);
    try { new RegExp(pattern); } catch (error) { throw new Error(`line ${i + 1}: ${error.message}`); }
    if (!row[1] || !row[2]) throw new Error(`line ${i + 1}: an empty Auto-links to or Safe replacement cell`);
    rows.push({ pattern, autoLinksTo: row[1], safeReplacement: row[2] });
  }
  // GitHub reads a text line right after a table as one more row, also without a leading pipe. The
  // line as written decides: a line of only code or a comment is blank in the prose.
  const next = header + 2 + rows.length;
  if (next < end && lines[next].trim()) throw new Error(`line ${next + 1}: the table must end with a blank line; start every row with |`);
  if (rows.length === 0) throw new Error(`line ${header + 1}: the table has no rows`);
  return rows;
}

// Files a run writes after init, from Step 5's link-patterns.json on. What Steps 1-4 write into the
// same directory (raw-pr.json, raw-threads.json, threads-digest.md, diff.txt, changed-files.txt,
// worktree-config.json) stays. In clean mode, or with no registry `worktree` block, raw-threads.json,
// threads-digest.md or worktree-config.json is an earlier run's file that nothing reads in this run.
const LATER_OUTPUTS = ['coding-standards.json', 'design-docs.json', 'review.md', 'pr-comment.md', 'comment-meta.json', 'link-patterns.json'];

if (command === 'init') {
  mkdirSync(sectionsDir, { recursive: true });
  // Clean any prior section files so a subagent's new section file doesn't collide with a prior run's.
  for (const f of readdirSync(sectionsDir)) {
    if (f.endsWith('.md')) rmSync(join(sectionsDir, f), { force: true });
  }
  // An earlier run's comment and its inputs must not survive: a run that stops before Step 8 would
  // otherwise leave the old pr-comment.md for the lint gate and the post.
  const removed = LATER_OUTPUTS.filter((f) => existsSync(join(base, f)));
  for (const f of removed) rmSync(join(base, f), { force: true });
  console.log(JSON.stringify({ sectionsDir, removed }));
  process.exit(0);
}

if (command === 'patterns') {
  const providerPath = arg('--provider', '');
  if (!providerPath) fail(1, '--provider <provider file> is required');
  const patternsFile = join(base, 'link-patterns.json');
  let rows;
  try {
    rows = readLinkPatterns(readFileSync(resolve(process.cwd(), providerPath), 'utf8'));
  } catch (error) {
    // An earlier run's file must not stand in for the table this run could not read.
    rmSync(patternsFile, { force: true });
    fail(1, `${providerPath}: ${error.message} (refusing to build the auto-link gate without it)`);
  }
  mkdirSync(base, { recursive: true });
  writeFileSync(patternsFile, JSON.stringify(rows, null, 2) + '\n');
  console.log(JSON.stringify({ patternsFile, patterns: rows.map((r) => r.pattern) }));
  process.exit(0);
}

if (command === 'review') {
  if (!existsSync(sectionsDir)) fail(1, `sections dir not found: ${sectionsDir} (run "init" + Step 7 first)`);
  // Sort by filename so the numeric section prefixes (00-, 05-, 10-, ...) order correctly.
  const files = readdirSync(sectionsDir).filter((f) => f.endsWith('.md')).sort();
  // Explicit blank-line delimiter -- a section missing its trailing newline must not collapse into the next heading.
  const body = files.map((f) => readTrim(join(sectionsDir, f))).join('\n\n');
  const reviewFile = join(base, 'review.md');
  writeFileSync(reviewFile, body + '\n');
  console.log(JSON.stringify({ reviewFile, sections: files.length }));
  process.exit(0);
}

if (command === 'comment') {
  const metaPath = arg('--meta', '');
  const meta = metaPath ? readJson(resolve(process.cwd(), metaPath)) : null;
  if (metaPath && !meta) fail(1, `--meta file unreadable or not valid JSON: ${metaPath}`);
  const m = meta || {};
  const model = typeof m.model === 'string' ? m.model.trim() : '';
  const tool = m.tool || 'pr-review';
  const version = m.version || '';
  // Required sections must exist -- a missing one is a workflow error, not an uncaught ENOENT throw.
  for (const req of ['05-tldr.md', '10-intent.md']) {
    if (!existsSync(join(sectionsDir, req))) fail(1, `required section missing: sections/${req} (run Step 7 / Step 8 first)`);
  }
  const header = `## AI Code Review\n\n*Generated by GitHub Copilot${model ? ` (${model})` : ''} | ${tool} ${version}*`;
  const tldr = readTrim(join(sectionsDir, '05-tldr.md'));
  const footer = '---\n_[AI-generated review - please verify before acting]_';

  // Curated collapsible catalog (render order). Each present section is folded into a <details> block so the
  // posted comment stays scannable across multiple review rounds. Only the CURATED sections go in the comment:
  // the raw subagent analyses (20-logic / 30-impact / 40-quality) are deliberately NOT included -- they
  // duplicate the validated findings 2-3x and, being PRE-validation, can contradict the Finding Validation
  // verdicts (e.g. show a claim the validator later refuted). They stay in review.md for local exploration.
  // 15-design is the one pre-validation section posted: its assessment, sketch and peer comparison appear
  // nowhere else, so its label points the reader to the Action Items for the validated verdicts.
  // The ICM comment (90-icm.md) is likewise NOT posted -- it stays local-only for manual copy-paste into ICM
  // (contract: reference.md / the PR Comment Rules in steps/finalize.md). Do NOT add an 'icm' entry back to this catalog.
  const CATALOG = [
    { key: 'intent', file: '10-intent.md', label: 'Intent & Approach' },
    { key: 'design', file: '15-design.md', label: 'Design Review — pre-validation; Action Items carry the validated verdicts' },
    { key: 'validation', file: '50-validation.md', label: 'Finding Validation — per-finding verdicts + evidence' },
  ];
  const collapseSet = Array.isArray(m.collapse) ? new Set(m.collapse) : null; // null = collapse every present section
  const wrap = m.wrap !== false; // outer whole-comment <details open>; default on
  const verdict = m.verdict || parseVerdict(tldr); // outer summary suffix

  // ADO renders <details> only with a blank line after </summary> AND after </details>; GitHub tolerates it.
  function collapsible(label, body) {
    return `<details>\n<summary><strong>${escapeHtml(label)}</strong></summary>\n\n${body}\n\n</details>`;
  }
  // Strip a single leading "## Heading" line (+ trailing blank) so it doesn't duplicate the <summary> label.
  function stripLeadHeading(body) {
    return body.replace(/^##\s+.*\r?\n\r?\n?/, '');
  }

  // Build the collapsed section blocks in catalog order.
  const blocks = [];
  for (const s of CATALOG) {
    const p = join(sectionsDir, s.file);
    if (!existsSync(p)) continue;
    const raw = readTrim(p);
    if (!raw) continue;
    const doCollapse = collapseSet ? collapseSet.has(s.key) : true;
    blocks.push({ key: s.key, text: doCollapse ? collapsible(s.label, stripLeadHeading(raw)) : raw });
  }

  const inner = [header, tldr, ...blocks.map((b) => b.text), footer].filter((p) => p !== '');
  const bodyStr = inner.join('\n\n');
  // Wrap the whole comment in an outer <details open> (default-expanded; click the inline summary to collapse
  // the entire round). The formal `## AI Code Review` heading is kept inside as body content.
  const out = wrap
    ? `<details open>\n<summary><strong>AI Code Review${verdict ? ` &mdash; ${escapeHtml(verdict)}` : ''}</strong></summary>\n\n${bodyStr}\n\n</details>\n`
    : bodyStr + '\n';

  const commentFile = join(base, 'pr-comment.md');
  writeFileSync(commentFile, out);
  console.log(JSON.stringify({ commentFile, bytes: out.length, wrapped: wrap, collapsed: blocks.map((b) => b.key) }));
  process.exit(0);
}

if (command === 'lint') {
  const file = join(base, 'pr-comment.md');
  if (!existsSync(file)) fail(1, `pr-comment.md not found: ${file} (build it first)`);
  const lines = readFileSync(file, 'utf8').split(/\r\n|\r|\n/);

  // Both checks skip fenced code blocks, inline code spans and HTML comments.
  const visibleProse = scanMarkdown(lines).prose;

  // Check 1: any markdown link whose target is not an absolute URL / anchor is a workspace-relative
  // path -- forbidden in the posted comment (it would 404 or leak a local path).
  const relRe = /\]\((?!https?:|mailto:|#)/;
  const relativeLinks = [];
  visibleProse.forEach((ln, i) => { if (relRe.test(ln)) relativeLinks.push({ line: i + 1, text: lines[i].trim() }); });

  // Check 2: each provider forbiddenAutoLinkPatterns entry (regex that a host would auto-link), matched
  // against the text a host would auto-link: also not inside a Markdown link or a URL. Those are the
  // providers' safe replacements, and a file permalink embeds the head commit SHA, so matching whole
  // lines fails every review that links a file.
  const visible = visibleProse.map((ln) => ln
    .replace(/!?\[[^\]]*\]\([^)\s]*(?:\s+"[^"]*")?\)/g, ' ')
    .replace(/<(?:https?|mailto):[^>\s]*>/g, ' ')
    .replace(/\bhttps?:\/\/[^\s)>\]]+/g, ' '));
  const autoLinks = [];
  const patternsPath = arg('--patterns', join('pr-review', repo, prId, 'link-patterns.json'));
  const patterns = readJson(resolve(process.cwd(), patternsPath));
  // Refuse to silently skip the gate: a missing, invalid or empty patterns file is a hard error, not a
  // bypass. Every provider has a table, and the patterns command never writes an empty one.
  if (!Array.isArray(patterns) || patterns.length === 0) {
    fail(1, `--patterns file missing, not a JSON array or empty: ${patternsPath} (refusing to skip the auto-link gate; build it with the patterns command)`);
  }
  for (const p of patterns) {
    let re;
    try {
      if (typeof p?.pattern !== 'string' || !p.pattern) throw new Error('no pattern string');
      re = new RegExp(p.pattern);
    } catch (error) {
      fail(1, `--patterns entry ${JSON.stringify(p)} is not a usable regex (${error.message}); rebuild the file with the patterns command`);
    }
    const hits = [];
    visible.forEach((ln, i) => { if (re.test(ln)) hits.push(i + 1); });
    if (hits.length) autoLinks.push({ pattern: p.pattern, autoLinksTo: p.autoLinksTo, safe: p.safeReplacement, lines: hits });
  }

  const clean = relativeLinks.length === 0 && autoLinks.length === 0;
  console.log(JSON.stringify({ clean, relativeLinks, autoLinks }));
  process.exit(clean ? 0 : 3);
}
