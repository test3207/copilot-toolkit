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
//   tldr     --repo <name> --pr-id <id>                          # Step 8: check result.json -> sections/05-tldr.md + review.json
//   review   --repo <name> --pr-id <id>                          # Step 9.1: concat sections/*.md -> review.md
//   comment  --repo <name> --pr-id <id> --meta <json-file>       # provider: build curated pr-comment.md with review.json embedded
//   lint     --repo <name> --pr-id <id> [--patterns <json-file>] # Step 9.1b: check prose outside code and HTML comments; default link-patterns.json
//
// result.json:     the Step 8 verdict and Action Items the main agent writes; its fields are in pr-review's
//                  reference.md. tldr reports every field it refuses at once, then sorts the items, numbers
//                  them A1..An and renders 05-tldr.md and review.json (schema pr-review/v1) from the one file.
// --meta json:     { "model": "...",                         // "" or absent = no model named; the header drops the parentheses
//                    "tool": "pr-review", "version": "vX.Y.Z",
//                    "verdict": "Approve with Comments",    // optional; else review.json's verdict
//                    "collapse": ["intent","design","validation"], // optional; omit = collapse ALL present curated sections; [] = render flat (no <details>)
//                    "wrap": true,                           // optional; outer whole-comment <details open> (one togglable block per review round); default true
//                    "data": "top",                          // optional; where review.json goes as a hidden HTML comment: top (default), bottom or none
//                    "maxLength": 65536 }                    // optional; the host's comment limit in characters: curated sections are
//                                                            // left out (design, then validation, then intent) until the comment fits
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

if (!command || !['init', 'patterns', 'tldr', 'review', 'comment', 'lint'].includes(command)) {
  fail(1, 'first arg must be "init", "patterns", "tldr", "review", "comment", or "lint"');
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
const LATER_OUTPUTS = ['coding-standards.json', 'design-docs.json', 'review.md', 'pr-comment.md', 'comment-meta.json', 'link-patterns.json', 'result.json', 'review.json'];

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

// The closed tag sets of tags.md and the values of the TL;DR metrics. The helper tests check the tag
// sets against the allowlist the pr-review agents carry.
const SEVERITIES = ['High', 'Medium', 'Low', 'Nit'];
const KINDS = ['Bug', 'Design', 'Style', 'Perf', 'Security', 'Test', 'Docs', 'A11y'];
const VERDICTS = ['Approve', 'Approve with Comments', 'Request Changes'];
const SOURCES = ['logic', 'impact', 'quality', 'design'];
const VALIDATIONS = ['confirmed', 'upgraded', 'theoretical', 'refuted', 'unverifiable'];
const METRIC_VALUES = {
  riskLevel: ['Low', 'Medium', 'High'],
  logicComplexity: ['Low', 'Medium', 'High'],
  testCoverage: ['OK', 'Gap', 'N/A'],
  designFit: ['Fits', 'Fits with concerns', 'Rework suggested'],
};
const METRIC_COUNTS = ['filesChanged', 'linesAdded', 'linesDeleted'];
const RESULT_KEYS = ['headSha', 'verdict', 'summary', 'metrics', 'cleanMode', 'actionItems', 'notActioned', 'coverage'];
const ITEM_KEYS = ['severity', 'kinds', 'needsConfirm', 'blocking', 'path', 'startLine', 'endLine', 'url', 'description', 'source', 'validation'];
const COVERAGE_LABELS = { analyzed: 'Analyzed in depth', sampled: 'Sampled', skipped: 'Skipped' };

// A bracket tag such as [High] or **[Bug]** at the start. A Markdown link there is fine, also one whose
// text holds brackets, such as [app/[id]/page.tsx#L2](url): a tag holds no bracket.
const LEADING_TAG = /^\s*(?:\*\*)?\[[^[\]]+\](?!\()/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneLine = (v) => typeof v === 'string' && v.trim() !== '' && !/[\r\n]/.test(v);

// Every field of result.json that is wrong, as "<field>: <what it must be>", so one edit fixes them all.
// An unknown key is refused too: a misspelled optional field would otherwise read as its default.
function checkResult(r) {
  const problems = [];
  const bad = (field, message) => problems.push(`${field}: ${message}`);
  const oneOf = (field, v, set) => { if (!set.includes(v)) bad(field, `${JSON.stringify(v) ?? 'missing'}, not one of ${set.join(' | ')}`); };
  const known = (field, obj, keys) => Object.keys(obj).filter((k) => !keys.includes(k)).forEach((k) => bad(`${field}${k}`, 'unknown field'));
  if (!isObject(r)) return ['result.json: not a JSON object'];
  known('', r, RESULT_KEYS);
  if (typeof r.headSha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(r.headSha)) bad('headSha', 'the PR head commit SHA');
  oneOf('verdict', r.verdict, VERDICTS);
  if (!oneLine(r.summary)) bad('summary', 'one paragraph, on one line');
  if (!isObject(r.metrics)) bad('metrics', 'an object');
  const metrics = isObject(r.metrics) ? r.metrics : {};
  known('metrics.', metrics, [...Object.keys(METRIC_VALUES), ...METRIC_COUNTS]);
  for (const [k, set] of Object.entries(METRIC_VALUES)) oneOf(`metrics.${k}`, metrics[k], set);
  for (const k of METRIC_COUNTS) if (!Number.isInteger(metrics[k]) || metrics[k] < 0) bad(`metrics.${k}`, 'a whole number, 0 or more');
  if (r.cleanMode !== undefined && typeof r.cleanMode !== 'boolean') bad('cleanMode', 'true or false');
  if (!Array.isArray(r.actionItems)) bad('actionItems', 'an array, [] when no item survives');
  (Array.isArray(r.actionItems) ? r.actionItems : []).forEach((it, i) => {
    const f = (k) => `actionItems[${i}].${k}`;
    if (!isObject(it)) { bad(`actionItems[${i}]`, 'an object'); return; }
    known(`actionItems[${i}].`, it, ITEM_KEYS);
    oneOf(f('severity'), it.severity, SEVERITIES);
    const kinds = Array.isArray(it.kinds) ? it.kinds : [];
    if (it.kinds !== undefined && (!Array.isArray(it.kinds) || new Set(kinds).size !== kinds.length)) bad(f('kinds'), 'an array without repeats');
    kinds.forEach((k, j) => oneOf(`${f('kinds')}[${j}]`, k, KINDS));
    oneOf(f('source'), it.source, SOURCES);
    if (kinds.includes('Design') && it.source !== 'design') bad(f('kinds'), 'Design only on a finding of pr-design-reviewer (source "design")');
    for (const k of ['needsConfirm', 'blocking']) if (it[k] !== undefined && typeof it[k] !== 'boolean') bad(f(k), 'true or false');
    if (it.validation !== undefined && it.validation !== null) oneOf(f('validation'), it.validation, VALIDATIONS);
    else if (it.severity === 'High' || it.severity === 'Medium') bad(f('validation'), 'the validator verdict: every Medium+ finding goes through Step 7e');
    // The tags.md table "Validator verdict -> tag effect".
    if (it.validation === 'refuted' && (it.severity !== 'Nit' || it.needsConfirm)) bad(f('validation'), 'a refuted finding stays only as a Nit, without needsConfirm');
    if (it.validation === 'unverifiable' && it.needsConfirm !== true) bad(f('needsConfirm'), 'true on an unverifiable finding');
    if (['confirmed', 'upgraded', 'theoretical'].includes(it.validation) && it.needsConfirm === true) bad(f('needsConfirm'), `false on a ${it.validation} finding: the validator settled it`);
    if (it.validation === 'theoretical' && kinds.includes('Design') && it.severity !== 'Low') bad(f('severity'), '"Low" on a theoretical Design finding');
    // A Bug blocks only with a standard-workflow repro, which the main agent judges; a Design at High
    // without needsConfirm always does (tags.md Verdict mapping).
    const forces = it.needsConfirm !== true && ((kinds.includes('Bug') && (it.severity === 'High' || it.severity === 'Medium')) || (kinds.includes('Design') && it.severity === 'High'));
    if (it.blocking === true && !forces) bad(f('blocking'), 'true only on a Bug at Medium+ or a Design at High, without needsConfirm');
    if (it.blocking === true && it.validation === 'theoretical') bad(f('blocking'), 'false on a theoretical finding: only unusual input triggers it, so it has no standard-workflow repro');
    if (it.blocking !== true && kinds.includes('Design') && it.severity === 'High' && it.needsConfirm !== true) bad(f('blocking'), 'true on a Design finding at High without needsConfirm: it forces Request Changes');
    if (!oneLine(it.path) || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(it.path) || it.path.includes('\\') || it.path.split('/').includes('..')) {
      bad(f('path'), 'the repo-relative path, with / separators');
    }
    if (!Number.isInteger(it.startLine) || it.startLine < 1) bad(f('startLine'), 'a line number, 1 or more');
    if (it.endLine !== undefined && it.endLine !== null && (!Number.isInteger(it.endLine) || it.endLine < it.startLine)) bad(f('endLine'), 'a line number, startLine or more');
    if (typeof it.url !== 'string' || !/^https?:\/\/\S+$/.test(it.url)) bad(f('url'), 'the absolute file link from the finding');
    if (!oneLine(it.description)) bad(f('description'), 'one line');
    else if (LEADING_TAG.test(it.description)) bad(f('description'), 'the text only: tags go in severity, kinds and needsConfirm');
  });
  if (r.notActioned !== undefined && !Array.isArray(r.notActioned)) bad('notActioned', 'an array');
  (Array.isArray(r.notActioned) ? r.notActioned : []).forEach((n, i) => {
    if (!isObject(n)) { bad(`notActioned[${i}]`, 'an object'); return; }
    known(`notActioned[${i}].`, n, ['description', 'reason']);
    for (const k of ['description', 'reason']) if (!oneLine(n[k])) bad(`notActioned[${i}].${k}`, 'one line');
    // A tag would make a parser of the comment count the line as an Action Item.
    if (oneLine(n.description) && LEADING_TAG.test(n.description)) bad(`notActioned[${i}].description`, 'the finding without tags');
  });
  if (r.coverage !== undefined && r.coverage !== null) {
    if (!isObject(r.coverage)) bad('coverage', 'null or an object');
    else {
      known('coverage.', r.coverage, Object.keys(COVERAGE_LABELS));
      for (const k of Object.keys(COVERAGE_LABELS)) {
        const v = r.coverage[k];
        if (v !== undefined && (!Array.isArray(v) || !v.every(oneLine))) bad(`coverage.${k}`, 'an array of paths');
      }
    }
  }
  const blocking = (Array.isArray(r.actionItems) ? r.actionItems : []).filter((it) => it?.blocking === true).length;
  if (blocking > 0 && r.verdict !== 'Request Changes') bad('verdict', `"Request Changes": ${blocking} item(s) block`);
  return problems;
}

// tags.md sort order: Severity high to low, then Bug before Design before the rest; ties keep their order.
function sortItems(items) {
  const kindRank = (it) => (it.kinds.includes('Bug') ? 0 : it.kinds.includes('Design') ? 1 : 2);
  return items
    .map((it, at) => ({ it, at }))
    .sort((a, b) => SEVERITIES.indexOf(a.it.severity) - SEVERITIES.indexOf(b.it.severity) || kindRank(a.it) - kindRank(b.it) || a.at - b.at)
    .map(({ it }, n) => ({ id: `A${n + 1}`, ...it }));
}

function renderTldr(r, items, blocking) {
  const m = r.metrics;
  const out = ['## TL;DR', '', `**Verdict: ${r.verdict}**`, '', r.summary, '',
    '| Metric | Value |', '| ------ | ----- |',
    `| Risk Level | ${m.riskLevel} |`, `| Files Changed | ${m.filesChanged} |`, `| Lines Changed | ${m.linesAdded} / ${m.linesDeleted} |`,
    `| Logic Complexity | ${m.logicComplexity} |`, `| Test Coverage | ${m.testCoverage} |`, `| Design Fit | ${m.designFit} |`,
    `| Blocking Issues | ${blocking} |`];
  if (r.cleanMode) out.push('', '> Clean mode: earlier PR comments were not read, so this review may repeat feedback already given.');
  out.push('', '## Action Items', '');
  if (items.length === 0) out.push('(none)');
  else {
    out.push(`${items.length} item${items.length === 1 ? '' : 's'} for author response (tags per tags.md — Severity -> Kind -> Confidence):`, '');
    for (const it of items) {
      const tags = [it.severity, ...it.kinds, ...(it.needsConfirm ? ['needs-confirm'] : [])].map((t) => `**[${t}]**`).join(' ');
      const lines = `L${it.startLine}${it.endLine !== it.startLine ? `-L${it.endLine}` : ''}`;
      // Tags first: parsers of earlier comments read an item's tags from the start of its line.
      out.push(`- [ ] ${tags} \`${it.id}\` [${it.path}#${lines}](${it.url}) -- ${it.description}`);
    }
  }
  if (r.notActioned.length) {
    out.push('', '**Not Action Items** (no change asked in this PR):', '', ...r.notActioned.map((n) => `- ${n.description} -- ${n.reason}`));
  }
  const coverage = Object.entries(COVERAGE_LABELS).filter(([k]) => r.coverage?.[k]?.length);
  if (coverage.length) {
    out.push('', '### Coverage Note', '', ...coverage.map(([k, label]) => `- ${label}: ${r.coverage[k].map((p) => `\`${p}\``).join(', ')}`));
  }
  return out.join('\n') + '\n';
}

if (command === 'tldr') {
  const resultFile = join(base, 'result.json');
  const tldrFile = join(sectionsDir, '05-tldr.md');
  const reviewJson = join(base, 'review.json');
  // A refused result must not leave an earlier TL;DR or data behind for the comment to pick up.
  const refuse = (error, problems) => {
    rmSync(tldrFile, { force: true });
    rmSync(reviewJson, { force: true });
    console.error(JSON.stringify(problems ? { error, problems } : { error }));
    process.exit(1);
  };
  if (!existsSync(sectionsDir)) refuse(`sections dir not found: ${sectionsDir} (run "init" first)`);
  if (!existsSync(resultFile)) refuse(`result.json not found: ${resultFile} (write it in Step 8)`);
  let r;
  try { r = JSON.parse(readFileSync(resultFile, 'utf8')); } catch (error) { refuse(`result.json is not valid JSON: ${error.message}`); }
  const problems = checkResult(r);
  if (problems.length) refuse(`result.json has ${problems.length} problem(s); fix them all, then run tldr again`, problems);
  const items = sortItems(r.actionItems.map((it) => ({
    severity: it.severity, kinds: it.kinds ?? [], needsConfirm: it.needsConfirm === true, blocking: it.blocking === true,
    path: it.path, startLine: it.startLine, endLine: it.endLine ?? it.startLine, url: it.url,
    description: it.description, source: it.source, validation: it.validation ?? null,
  })));
  const blocking = items.filter((it) => it.blocking).length;
  const result = { ...r, cleanMode: r.cleanMode === true, notActioned: r.notActioned ?? [], coverage: r.coverage ?? null };
  writeFileSync(tldrFile, renderTldr(result, items, blocking));
  const data = {
    schema: 'pr-review/v1', repo, prId: /^\d+$/.test(prId) ? Number(prId) : prId, headSha: r.headSha,
    verdict: r.verdict, blockingIssues: blocking, summary: r.summary,
    metrics: Object.fromEntries(['riskLevel', 'filesChanged', 'linesAdded', 'linesDeleted', 'logicComplexity', 'testCoverage', 'designFit'].map((k) => [k, r.metrics[k]])),
    cleanMode: result.cleanMode,
    actionItems: items.map(({ url, ...it }) => it),
    notActioned: result.notActioned, coverage: result.coverage,
  };
  writeFileSync(reviewJson, JSON.stringify(data, null, 2) + '\n');
  console.log(JSON.stringify({ tldrFile, reviewJson, verdict: r.verdict, actionItems: items.length, blockingIssues: blocking }));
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
  const placement = m.data ?? 'top';
  if (!['top', 'bottom', 'none'].includes(placement)) fail(1, `--meta data must be "top", "bottom" or "none", not ${JSON.stringify(m.data)}`);
  const maxLength = m.maxLength ?? Infinity;
  if (maxLength !== Infinity && (!Number.isInteger(maxLength) || maxLength < 1)) fail(1, `--meta maxLength must be a positive whole number, not ${JSON.stringify(m.maxLength)}`);
  // Required sections must exist -- a missing one is a workflow error, not an uncaught ENOENT throw.
  for (const req of ['05-tldr.md', '10-intent.md']) {
    if (!existsSync(join(sectionsDir, req))) fail(1, `required section missing: sections/${req} (run Step 7 / Step 8 first)`);
  }
  const reviewJson = join(base, 'review.json');
  const data = readJson(reviewJson);
  if (!isObject(data)) fail(1, `review.json missing or not valid JSON: ${reviewJson} (run tldr first, Step 8)`);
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
    { key: 'intent', file: '10-intent.md', label: 'Intent & Approach', name: 'Intent & Approach' },
    { key: 'design', file: '15-design.md', label: 'Design Review — pre-validation; Action Items carry the validated verdicts', name: 'Design Review' },
    { key: 'validation', file: '50-validation.md', label: 'Finding Validation — per-finding verdicts + evidence', name: 'Finding Validation' },
  ];
  // Over the host's limit, the curated sections go first, the longest and least needed first. The TL;DR,
  // its Action Items and the data block always stay.
  const DROP_ORDER = ['design', 'validation', 'intent'];
  const collapseSet = Array.isArray(m.collapse) ? new Set(m.collapse) : null; // null = collapse every present section
  const wrap = m.wrap !== false; // outer whole-comment <details open>; default on
  const verdict = m.verdict || data.verdict || parseVerdict(tldr); // outer summary suffix
  // review.json as one hidden line, first (or last) so an agent reads it before the human text. The JSON
  // escapes the one sequence that would end the comment early; JSON reads \u003e as ">" again.
  // The marker does not start with "pr-review": parsers of earlier comments take any
  // "<!-- pr-review..." comment for a head marker of their own. The words "AI Code Review" sit in the
  // first line after it, because a watcher can look for them near the start of the body.
  const dataBlock = placement === 'none' ? '' : [
    '<!-- ai-code-review:data v1',
    'AI Code Review, machine-readable: the JSON on the next line (schema pr-review/v1) holds the verdict, the metrics and the Action Items. An agent can read it instead of the rest of this comment.',
    JSON.stringify(data).replace(/--(!?)>/g, '--$1\\u003e'),
    '-->',
  ].join('\n');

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
    blocks.push({ key: s.key, name: s.name, text: doCollapse ? collapsible(s.label, stripLeadHeading(raw)) : raw });
  }

  function build(kept, omitted) {
    const note = omitted.length
      ? `_Left out of this comment for the host's ${maxLength}-character limit: ${omitted.map((b) => b.name).join(', ')}. The reviewer's local review.md has the full text._`
      : '';
    const inner = [header, tldr, ...kept.map((b) => b.text), note, footer].filter((p) => p !== '');
    const bodyStr = inner.join('\n\n');
    // Wrap the whole comment in an outer <details open> (default-expanded; click the inline summary to collapse
    // the entire round). The formal `## AI Code Review` heading is kept inside as body content.
    const human = wrap
      ? `<details open>\n<summary><strong>AI Code Review${verdict ? ` &mdash; ${escapeHtml(verdict)}` : ''}</strong></summary>\n\n${bodyStr}\n\n</details>`
      : bodyStr;
    if (placement === 'top') return `${dataBlock}\n\n${human}\n`;
    if (placement === 'bottom') return `${human}\n\n${dataBlock}\n`;
    return human + '\n';
  }

  let kept = blocks;
  const dropped = [];
  let out = build(kept, dropped);
  for (const key of DROP_ORDER) {
    if (out.length <= maxLength) break;
    const block = kept.find((b) => b.key === key);
    if (!block) continue;
    kept = kept.filter((b) => b !== block);
    dropped.push(block);
    out = build(kept, dropped);
  }
  const commentFile = join(base, 'pr-comment.md');
  if (out.length > maxLength) {
    // An earlier comment must not stay behind for the lint gate and the post.
    rmSync(commentFile, { force: true });
    fail(1, `the comment has ${out.length} characters without the curated sections, over the host's limit of ${maxLength}: shorten the summary or the Action Item descriptions in result.json, then run tldr and comment again`);
  }
  writeFileSync(commentFile, out);
  console.log(JSON.stringify({ commentFile, bytes: out.length, wrapped: wrap, collapsed: kept.map((b) => b.key), data: placement, omitted: dropped.map((b) => b.key) }));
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
