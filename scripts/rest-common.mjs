// rest-common.mjs -- what the REST helpers (ado-rest, github-rest, kusto-rest) share: how they exit,
// how they write a result, how ado-rest and kusto-rest ask az for a bearer token, and the digest of a
// PR's earlier comments that ado-rest and github-rest write for pr-review Step 2 (get-threads --digest).

import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname } from 'node:path';
import { scanMarkdown } from './markdown-code.mjs';

export class ExitError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Signal an exit WITHOUT process.exit(): a hard exit while undici's keep-alive socket is mid
// teardown trips a libuv assertion on Windows. Throw instead; runMain sets exitCode.
export function fail(code, message) { throw new ExitError(code, message); }

export function runMain(name, main) {
  main().catch((e) => {
    if (e instanceof ExitError) { if (e.message) console.error(`${name}: ${e.message}`); process.exitCode = e.code; }
    else { console.error(`${name}: ${e.stack || e.message}`); process.exitCode = 1; }
  });
}

// With outPath the data goes to that file (its path logged to stderr); otherwise to stdout, ending in a newline.
export function writeOutput(name, data, outPath) {
  if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, data); console.error(`${name}: wrote ${outPath}`); }
  else process.stdout.write(data.endsWith('\n') ? data : `${data}\n`);
}

// The caller validates `resource` (a GUID or an https URL), so it is safe in the command line. az runs
// from the temporary directory with telemetry off: its telemetry uploader outlives the call, and
// with the caller's directory as its working directory it kept that directory from being deleted.
export function azToken(resource, service) {
  try {
    const out = execSync(`az account get-access-token --resource ${resource} --query accessToken -o tsv`, {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000, windowsHide: true,
      cwd: os.tmpdir(), env: { ...process.env, AZURE_CORE_COLLECT_TELEMETRY: 'false' },
    }).trim();
    if (!out) throw new Error('empty token');
    return out;
  } catch (e) {
    return fail(3, `could not get ${service} token via az (resource ${resource}). Run \`az login\`. ${(e.stderr || e.message || '').toString().trim()}`);
  }
}

// The raw comment lists hold API metadata and the full bodies of earlier AI Code Review comments (one
// heavily iterated PR's reached 266 KB). The digest keeps who said what, where and when: each body
// without HTML and link targets, an earlier AI Code Review (the comment pr-review-assemble.mjs builds)
// cut to its verdict, TL;DR paragraph and Action Items, and any other body cut after DIGEST_BODY_LIMIT
// characters with a pointer to the raw file. Code is left as written.
export const DIGEST_BODY_LIMIT = 2000;
// A tag never spans a line or a held code run (see maskCode).
const HTML_TAG = /<\/?(?:details|summary|strong|em|b|i|u|s|del|ins|small|kbd|sub|sup|br|hr|p|div|span|img|picture|source|a|table|thead|tbody|tr|td|th|ul|ol|li|h[1-6]|blockquote|code|pre|g-emoji)\b[^>\n\u0000]*>/gi;
// A link keeps its text; its target may hold one level of parentheses.
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g;
const VERDICT = /\*\*Verdict:\s*([^*]+?)\s*\*\*/;

// Each run of code (a fenced block, a code span) becomes a placeholder while the markup around it is
// read and stripped, so an example in code is neither taken for structure nor rewritten. A fenced line
// is held whole, blank ones too. scanMarkdown does not read indented code blocks or a fence inside a
// block quote, so any line indented four columns and any quote line is held whole: that keeps some
// markup in a list item or a quote, which costs a few characters, where stripping code would change
// what it says.
function maskCode(text) {
  const lines = text.split('\n');
  const { prose, fenceStart } = scanMarkdown(lines, { maskComments: false });
  const code = [];
  const hold = (run) => `\u0000${code.push(run) - 1}\u0000`;
  const masked = lines.map((line, i) => {
    if (fenceStart[i] >= 0 || /^ {0,3}>/.test(line) || (/^(?: {4}|\t| {1,3}\t)/.test(line) && line.trim())) return hold(line);
    let out = '';
    let run = '';
    for (let c = 0; c < line.length; c++) {
      if (prose[i][c] === line[c]) {
        if (run) { out += hold(run); run = ''; }
        out += line[c];
      } else run += line[c];
    }
    return run ? out + hold(run) : out;
  }).join('\n');
  return { masked, unmask: (s) => s.replace(/\u0000(\d+)\u0000/g, (_, n) => code[Number(n)]) };
}

// null when the comment is not in that format (no verdict line or no Action Items heading): it is then
// compacted like any other comment, cut marker included.
function aiReviewDigest(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => VERDICT.test(line));
  const start = lines.findIndex((line) => /^#{2,3} Action Items\b/.test(line));
  if (at < 0 || start < 0) return null;
  const generated = /^\*Generated by (.+?)\*\s*$/m.exec(text);
  const out = [`Earlier AI Code Review${generated ? ` (${generated[1].trim()})` : ''}, verdict: ${VERDICT.exec(lines[at])[1]}.`];
  // The TL;DR paragraph follows the verdict line. The Action Items run on to the Not Action Items list,
  // which says why a finding is no Action Item (an earlier review says so in the TL;DR paragraph).
  let first = at + 1;
  while (first < lines.length && !lines[first].trim()) first++;
  let last = first;
  while (last < lines.length && lines[last].trim() && !/^(\||#)/.test(lines[last])) last++;
  if (last > first) out.push(`TL;DR: ${lines.slice(first, last).join(' ')}`);
  const end = lines.findIndex((line, i) => i > start && /^(#{1,3} |<\/?details|---\s*$)/.test(line));
  out.push('Action Items:', ...lines.slice(start + 1, end < 0 ? undefined : end));
  return out.join('\n');
}

export function compactCommentBody(body, rawFile = 'raw-threads.json') {
  const { masked, unmask } = maskCode(String(body ?? '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n'));
  let text = masked.replace(/<!--[\s\S]*?-->/g, '');
  const digest = /^## AI Code Review\s*$/m.test(text) ? aiReviewDigest(text) : null;
  const aiReview = digest !== null;
  if (aiReview) text = digest;
  text = unmask(text
    .replace(MARKDOWN_LINK, '$1')
    .replace(HTML_TAG, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n'))
    .trim();
  if (aiReview || text.length <= DIGEST_BODY_LIMIT) return text;
  // Never between the two halves of a surrogate pair.
  const cut = /[\uD800-\uDBFF]/.test(text[DIGEST_BODY_LIMIT - 1]) ? DIGEST_BODY_LIMIT - 1 : DIGEST_BODY_LIMIT;
  return `${text.slice(0, cut)} [cut: ${text.length - cut} more characters in ${rawFile}]`;
}

const when = (iso) => (typeof iso === 'string' ? iso.slice(0, 16).replace('T', ' ') : '');
const byTime = (key) => (a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''));

// One list item: the head line, then the compacted body indented under it.
function digestItem(indent, head, body, rawFile) {
  const text = compactCommentBody(body, rawFile);
  return [`${indent}- ${head}${text ? ':' : ''}`, ...(text ? text.split('\n').map((line) => (line ? `${indent}  ${line}` : '')) : [])];
}

function digestTitle(rawFile) {
  return [`# Earlier PR feedback (digest of ${rawFile})`, '',
    `HTML and link targets are removed (code is kept as written), an earlier AI Code Review keeps only its verdict, TL;DR paragraph and Action Items, and a long body is cut; ${rawFile} holds every comment whole.`, ''];
}

export function digestGithubThreads({ issueComments = [], reviewComments = [], reviews = [] } = {}, rawFile = 'raw-threads.json') {
  const who = (c) => `${c.user?.login ?? 'unknown'}${c.user?.type === 'Bot' ? ' (bot)' : ''}`;
  const out = digestTitle(rawFile);
  // An empty COMMENTED review only carries file comments, which the threads below list.
  const kept = reviews.filter((r) => String(r.body ?? '').trim() || ['APPROVED', 'CHANGES_REQUESTED'].includes(r.state)).sort(byTime('submitted_at'));
  out.push('## Reviews', '', ...(kept.length ? kept.flatMap((r) => digestItem('', `${who(r)}, ${r.state ?? 'no state'}, ${when(r.submitted_at)}`, r.body, rawFile)) : ['(none)']));
  const sorted = [...reviewComments].sort(byTime('created_at'));
  const threads = new Map();
  for (const c of sorted) {
    // Replies name their thread's first comment, also after that comment was deleted.
    const root = c.in_reply_to_id ?? c.id;
    if (!threads.has(root)) threads.set(root, []);
    threads.get(root).push(c);
  }
  out.push('', '## File comment threads', '');
  if (!threads.size) out.push('(none)');
  for (const [, comments] of threads) {
    const first = comments[0];
    const where = first.subject_type === 'file' ? ' (file comment)'
      : first.line ? `:${first.line}` : first.original_line ? `:${first.original_line} (outdated)` : '';
    out.push(`- ${first.path ?? 'unknown file'}${where}`, ...comments.flatMap((c) => digestItem('  ', `${who(c)}, ${when(c.created_at)}`, c.body, rawFile)));
  }
  const conversation = [...issueComments].sort(byTime('created_at'));
  out.push('', '## Conversation', '', ...(conversation.length ? conversation.flatMap((c) => digestItem('', `${who(c)}, ${when(c.created_at)}`, c.body, rawFile)) : ['(none)']));
  return `${out.join('\n')}\n`;
}

export function digestAdoThreads(threads = [], rawFile = 'raw-threads.json') {
  const out = digestTitle(rawFile);
  const kept = [];
  for (const thread of Array.isArray(threads) ? threads : []) {
    if (thread.isDeleted) continue;
    // commentType is a name on current servers and a number (3 = system) on older ones.
    const comments = (thread.comments || [])
      .filter((c) => !c.isDeleted && c.commentType !== 'system' && c.commentType !== 3 && String(c.content ?? '').trim())
      .sort(byTime('publishedDate'));
    if (comments.length) kept.push({ thread, comments });
  }
  kept.sort((a, b) => byTime('publishedDate')(a.comments[0], b.comments[0]));
  out.push('## Threads', '');
  if (!kept.length) out.push('(none)');
  for (const { thread, comments } of kept) {
    const context = thread.threadContext;
    const line = context?.rightFileStart?.line ?? context?.leftFileStart?.line;
    const where = context?.filePath ? `${context.filePath}${line ? `:${line}` : ''}` : 'PR conversation';
    out.push(`- ${where}, status ${thread.status ?? 'none'}`,
      // The author id is what a registry's bot-identity-ids list names.
      ...comments.flatMap((c) => digestItem('  ', `${c.author?.displayName ?? 'unknown'}${c.author?.id ? ` (id ${c.author.id})` : ''}, ${when(c.publishedDate)}`, c.content, rawFile)));
  }
  return `${out.join('\n')}\n`;
}
