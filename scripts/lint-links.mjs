#!/usr/bin/env node
// lint-links.mjs -- link-target gate: every file a markdown document names must exist.
//
// Two kinds of reference are checked in *.md files:
//   - Markdown links and images, [text](target), and reference definitions, [label]: target,
//     outside code spans and fenced blocks. The target resolves relative to the document; URLs and
//     in-page anchors are skipped, and a #fragment is dropped before the check. When the document
//     itself ships (install/runtime.mjs), the link must also land on a shipped file from the
//     document's place in the built runtime. A fragment (.github/fragments/, written by the build
//     into files in other directories) may hold no relative link at all.
//   - Toolkit paths, wherever they appear (prose, code spans, fenced blocks), in the spellings
//     recipes use:
//       {toolkit-root}/<path>          the built runtime: <path> must be shipped (install/runtime.mjs);
//       <toolkit-root>/<path>          the same, as the consumer template spells it
//       .copilot-toolkit/build/<path>  the same runtime, as mounted in a consumer
//       .copilot-toolkit/<path>        the source checkout, as mounted in a consumer
//       .github/skills/..., .github/agents/..., scripts/<name>.mjs, install/<name>.mjs
//                                      source paths relative to the toolkit root
//     A path with a placeholder (<name>, {repo}, *, ...) is skipped. Other spellings, such as a
//     consumer's own .github/pr-review.json or a skill-relative providers/ado.md, are not checked:
//     they name files outside this tree or rely on the reader's directory.
//
// Opt out an intentional reference with an HTML comment on the line immediately above it; above an
// opening fence, the comment covers the whole fenced block (as in lint-recipes):
//   <!-- lint-links: allow <reason> -->
//
// Usage:
//   node scripts/lint-links.mjs [<path> ...]   (no path = .github, templates, README.md and
//                                                INSTALL.md of this toolkit, regardless of cwd)
//
// stdout = one `<file>:<line>: <target>` per unresolved reference; a link that exists in source but
// not in the built runtime carries a ` (not in the built runtime)` suffix.
// Exit codes: 0 = clean | 1 = >=1 unresolved reference | 2 = bad usage / path not found.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCli, UsageError } from './cli-args.mjs';

function fail(code, message) {
  console.error(`lint-links: ${message}`);
  process.exit(code);
}

let paths;
try {
  paths = parseCli(process.argv.slice(2), { positionals: [0, Infinity] }).positionals;
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  fail(2, error.message);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (paths.length === 0) paths = ['.github', 'templates', 'README.md', 'INSTALL.md'].map((p) => join(root, p));

const { runtimeFiles, runtimePath } = await import(pathToFileURL(join(root, 'install', 'runtime.mjs')).href);
const shipped = runtimeFiles.map(runtimePath);
// A directory reference is fine when something ships under it; ./ and ../ segments are resolved first.
const isShipped = (path) => {
  const rel = path === '' ? '' : posix.normalize(path).replace(/^\.\/?$/, '');
  if (rel.startsWith('../')) return false;
  return rel === '' || shipped.some((file) => file === rel.replace(/\/$/, '') || file.startsWith(rel.endsWith('/') ? rel : `${rel}/`));
};
const inSource = (rel) => existsSync(join(root, rel));

function walk(p, acc) {
  let st;
  try { st = statSync(p); } catch { fail(2, `path not found: ${p}`); }
  if (st.isDirectory()) {
    for (const entry of readdirSync(p).sort()) walk(join(p, entry), acc);
  } else if (p.toLowerCase().endsWith('.md')) {
    acc.push(p);
  }
  return acc;
}

const files = [];
for (const p of paths) walk(resolve(p), files);

// The lookbehind keeps a longer path (repos/x/scripts/a.mjs, .copilot-toolkit/scripts/a.mjs) from
// also matching as a bare scripts/ path.
const toolkitPath = /(?<![\w./}-])(\{toolkit-root\}\/|<toolkit-root>\/|\.copilot-toolkit\/|\.github\/(?:skills|agents)\/|(?:scripts|install)\/(?=[\w.-]+\.mjs))[^\s"'`)\]>,;|]*/g;
// Inline links and images, with an optional <angle-bracket> destination (or one with balanced
// parentheses, such as guide(v2).md) and a "", '' or () title. The text may hold one level of
// brackets ([a[0]](x.md)) or a whole image ([![badge](b.svg)](x.md)); group 1 is that text, which
// is searched again for the image's own link.
const markdownLink = /!?\[((?:[^[\]]|\[[^[\]]*\](?:\([^()\s]*\))?)*)\]\(\s*(?:<([^>\n]*)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
// Reference definitions, [label]: target. A footnote ([^1]: text) is not a link.
// The destination may sit on the next line of the same paragraph.
const referenceDefinition = /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*\n?[ \t]*(?:<([^>\n]*)>|(\S+))/gm;
// A code span opens and closes with backtick runs of equal length (`x`, `` x ``). An opener after an
// odd number of backslashes is a literal backtick; inside the span, backslashes are literal.
const codeSpan = /(?<=(?:^|[^\\])(?:\\\\)*)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
const placeholder = /[<>{}*$]|\.\.\./;
const blockStart = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\|)/;
const allowMarker = /<!--\s*lint-links:\s*allow\b/i;

function toolkitPathResolves(prefix, rest) {
  if (prefix === '{toolkit-root}/' || prefix === '<toolkit-root>/') return isShipped(rest);
  // The build writes provenance.json and .gitignore next to the payload; they are not in runtimeFiles.
  if (prefix === '.copilot-toolkit/' && ['build/provenance.json', 'build/.gitignore'].includes(rest)) return true;
  if (prefix === '.copilot-toolkit/') return rest.startsWith('build/') ? isShipped(rest.slice('build/'.length)) : rest === 'build' || rest === '' || inSource(rest);
  return inSource(prefix + rest);
}

// A shipped document is read from the built runtime, where .github/skills and .github/agents become
// skills/ and agents/. Its relative link must land on a shipped file from there too.
const shippedSource = new Set(runtimeFiles);
function runtimeLinkResolves(file, rel) {
  const docRel = relative(root, file).split(sep).join('/');
  if (!shippedSource.has(docRel)) return true;
  const target = posix.normalize(posix.join(posix.dirname(runtimePath(docRel)), rel.split(sep).join('/')));
  return !target.startsWith('../') && isShipped(target);
}

// Links are checked when their paragraph ends and toolkit paths line by line, so each file's
// findings are sorted by line (links before paths within a line) before they are printed.
let unresolved = 0;
let findings = [];
function report(file, lineNumber, target, kind = 0) {
  findings.push({ lineNumber, kind, order: findings.length, text: `${file}:${lineNumber}: ${target}` });
  unresolved++;
}
function flushFindings() {
  findings.sort((a, b) => a.lineNumber - b.lineNumber || a.kind - b.kind || a.order - b.order);
  for (const finding of findings) console.log(finding.text);
  findings = [];
}

function checkLinkTarget(file, lineNumber, target) {
  // A URL (with a scheme, or protocol-relative) or an in-page anchor names nothing in this tree.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || target.startsWith('#')) return;
  // A #fragment or ?query is not part of the file name.
  let rel = target.split('#')[0].split('?')[0];
  try { rel = decodeURIComponent(rel); } catch { /* keep the raw target */ }
  if (!rel) return;
  if (relative(root, file).split(sep).join('/').startsWith('.github/fragments/')) report(file, lineNumber, `${target} (relative link in a fragment)`);
  else if (!existsSync(resolve(dirname(file), rel))) report(file, lineNumber, target);
  else if (!runtimeLinkResolves(file, rel)) report(file, lineNumber, `${target} (not in the built runtime)`);
}

// Links and code spans can wrap, so they are matched per paragraph (prose lines between blank
// lines and fences). Code spans are blanked in place so offsets still map to line numbers.
function checkParagraph(file, paragraph, allowed) {
  const lineAt = (offset) => paragraph.first + (paragraph.text.slice(0, offset).match(/\n/g)?.length ?? 0);
  const prose = paragraph.text.replace(codeSpan, (span) => span.replace(/[^\n]/g, ' '));
  const linksIn = (text, offset) => {
    for (const match of text.matchAll(markdownLink)) {
      const start = offset + match.index;
      const line = lineAt(start);
      // A backslash-escaped opener (\[text](x)) is literal text, not a link. (\![a](b) escapes only
      // the !, so it is still a link.)
      const escaped = match[0].startsWith('[') && (text.slice(0, match.index).match(/\\+$/)?.[0].length ?? 0) % 2 === 1;
      if (!escaped && !allowed.has(line)) checkLinkTarget(file, line + 1, match[2] ?? match[3]);
      // An image inside the link text has a destination of its own.
      linksIn(match[1], start + match[0].indexOf('[') + 1);
    }
  };
  linksIn(prose, 0);
  for (const definition of prose.matchAll(referenceDefinition)) {
    const line = lineAt(definition.index);
    if (!allowed.has(line)) checkLinkTarget(file, line + 1, definition[1] ?? definition[2]);
  }
}

function checkToolkitPaths(file, line, lineNumber) {
  for (const match of line.matchAll(toolkitPath)) {
    // An ellipsis is a placeholder; look for it before sentence punctuation is trimmed.
    if (match[0].slice(match[1].length).includes('...')) continue;
    // Then trim sentence punctuation, then emphasis markers that mirror the ones in front
    // (**path**.), so a trailing glob star stays a placeholder; then a :line or :line-line suffix.
    let target = match[0].replace(/[.,;:?!]+$/, '');
    const trail = target.match(/[*_]+$/)?.[0] ?? '';
    if (trail && line.slice(match.index - trail.length, match.index) === trail) target = target.slice(0, -trail.length);
    target = target.replace(/[.,;:?!]+$/, '').replace(/(?::\d+(?:-\d+)?)+$/, '');
    const rest = target.slice(match[1].length).split('#')[0].split('?')[0];
    if (placeholder.test(rest)) continue;
    if (!toolkitPathResolves(match[1], rest)) report(file, lineNumber, target, 1);
  }
}

for (const file of files) {
  const lines = readFileSync(file, 'utf8').split(/\r\n|\r|\n/);
  const allowed = new Set();
  let fence = null;
  let allowedFence = false;
  let paragraph = null;
  const endParagraph = () => {
    if (paragraph) checkParagraph(file, paragraph, allowed);
    paragraph = null;
  };
  lines.forEach((line, index) => {
    const marked = index > 0 && allowMarker.test(lines[index - 1]);
    // A fence may open inside a list item (- ```js).
    const opener = line.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})/);
    // A closing fence repeats the opener's character, at least as many times, with nothing after it.
    const fenceLine = Boolean(opener) && (fence === null || (opener[1].startsWith(fence) && line.trim() === opener[1]));
    const opening = fenceLine && fence === null;
    if (fenceLine) fence = opening ? opener[1] : null;
    // Like lint-recipes, a marker above a fence covers the whole block.
    if (opening) allowedFence = marked;
    const inAllowedFence = allowedFence && (fence !== null || fenceLine);
    if (fenceLine && !opening) allowedFence = false;
    if (marked || inAllowedFence) allowed.add(index);
    if (fence !== null || fenceLine || line.trim() === '') {
      endParagraph();
    } else if (paragraph && !blockStart.test(line)) {
      paragraph.text += `\n${line}`;
    } else {
      // A list item, table row or heading starts its own block, so a stray backtick in one row
      // cannot pair with one further down.
      endParagraph();
      paragraph = { first: index, text: line };
    }
    if (!allowed.has(index)) checkToolkitPaths(file, line, index + 1);
  });
  endParagraph();
  flushFindings();
}

process.exitCode = unresolved > 0 ? 1 : 0;

