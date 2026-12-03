#!/usr/bin/env node
// Scan files for private/business markers and emoji, neither of which may appear in public toolkit
// content.
//
// Walks one or more paths (file or directory) and matches each line of every included file
// against the marker regex and the emoji ranges defined below.
//
// Markers flagged:
//   - msazure                       (ADO org)
//   - microsoft.visualstudio        (legacy ADO host)
//   - microsofticm                  (ICM host)
//   - microsoft/OS                  (Windows OS repo path)
//   - PR 7-8 digit numbers          (internal ADO PR IDs)
//   - !N (7-8 digits)               (ADO !PR shorthand)
//   - GUIDs (8-4-4-4-12 hex)        (subscription / tenant / resource IDs)
//   - @microsoft.com                (corp email domain)
//   - .kusto.windows.net            (internal kusto cluster host)
//   - .kusto.net                    (internal kusto cluster host, short form)
//   - emoji and pictographs         (U+1F000-1FAFF, U+2600-27BF, U+2B00-2BFF, U+FE0F, plus any
//                                   character that displays as emoji by default, such as U+231A),
//                                   reported as "emoji U+XXXX". These ranges include dingbat marks
//                                   (U+2713) and arrows (U+2794-27BF, U+2B00-2BFF); the em dash,
//                                   the Arrows block (U+2190-21FF) and the multiplication sign are
//                                   outside them.
//
// Documented-public allowlist:
//   Values that MATCH the regex but are explicitly public (in Microsoft's published docs) are
//   exempted via --allow-value (one entry per value, case-insensitive). The default allowlist
//   carries the publicly documented ADO REST API resource GUID (Azure DevOps OAuth scope ID, see
//   learn.microsoft.com). Do NOT add ANYTHING else without an MS-public-docs URL in the same
//   commit. An emoji is exempted by its code point as printed (--allow-value U+2713) or by the
//   character itself, and only with a reason in the same commit. Allowing U+FE0F exempts every
//   symbol written with that selector, anywhere in the scan; drop the selector instead.
//
// Usage:
//   node scripts/lint-public.mjs --path .github,scripts,templates,install,INSTALL.md,README.md,plugin.json
//   node scripts/lint-public.mjs --path dist --exclude "*private*"
//
// Options:
//   --path <a,b,c>          files or directories to scan; directories are walked recursively.
//                           Repeatable. Default '.'.
//   --extension <.a,.b>     file extensions to include; a leading dot is optional. Repeatable.
//                           Default: markdown, scripts, config text.
//   --exclude <glob>        glob matched against the full path (* and ? only, case-insensitive;
//                           PowerShell's [abc] classes are not supported). Repeatable.
//   --allow-value <value>   literal matched-string value to exempt (case-insensitive string
//                           equality, NOT regex); an emoji also by its code point, e.g. U+2713.
//                           Repeatable.
//   --include-self          by default this script auto-excludes its own file, because the marker
//                           regex literal triggers every marker on itself. Pass this to scan it
//                           anyway (e.g. when verifying the regex).
//
// Output format: <file>:<line>: <matched-text>, or <file>:<line>: emoji U+XXXX
// Exit code:     0 = clean, 1 = at least one match, 2 = bad usage.

import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { parseCli, UsageError } from './cli-args.mjs';

function usage(message) {
  console.error(`lint-public: ${message}`);
  process.exit(2);
}

let parsed;
try {
  parsed = parseCli(process.argv.slice(2), {
    options: {
      ...Object.fromEntries(['path', 'extension', 'exclude', 'allow-value'].map((name) => [name, { type: 'string', multiple: true }])),
      'include-self': { type: 'boolean' },
    },
  });
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  usage(`${error.message.replace(/\.?$/, '.')} Lists are comma-separated: --path a,b,c`);
}

// A leak gate must fail closed on a usage error: a typo that silently fell back to the default
// scope would report clean over the wrong tree. That includes a flag that is present but yields
// nothing, such as `--path ,`.
function args(flag, def) {
  const given = parsed.values[flag.slice(2)];
  if (!given) return def;
  // Every occurrence must name something; an empty one next to a valid one would quietly narrow the scan.
  const lists = given.map((value) => value.split(',').filter(Boolean));
  if (lists.some((list) => list.length === 0)) usage(`${flag} was given no usable values.`);
  const out = lists.flat();
  return out;
}

const paths = args('--path', ['.']);
// path.extname always returns a leading dot, so a bare `md` would match nothing and the gate would
// scan zero files and exit 0.
const extensions = args('--extension', [
  '.md', '.ps1', '.psm1', '.sh', '.mjs', '.cjs', '.js', '.ts', '.json', '.jsonc', '.yml', '.yaml', '.txt',
]).map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase());
const excludes = args('--exclude', []);
const allowValues = args('--allow-value', []);
const includeSelf = parsed.values['include-self'] === true;

// Publicly documented values that match the regex but are EXPLICITLY public.
// Do NOT extend without an MS-public-docs URL pinned in the calling commit.
const allowlist = new Set(
  ['499b84ac-1321-427f-aa17-267ca6975798', ...allowValues].map((v) => v.toLowerCase())
);

// Single combined regex; case-insensitive at match time.
// Boundaries chosen so 'msazure' inside a longer identifier (e.g. 'msazure-cdn') still hits;
// bare 7-8 digit PR numbers require \b to avoid catching commit SHAs.
const pattern = [
  'msazure',
  'microsoft\\.visualstudio',
  'microsofticm',
  'microsoft/OS',
  '\\bPR\\s+\\d{7,8}\\b',
  '![0-9]{7,8}\\b',
  '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',
  '@microsoft\\.com',
  '\\.kusto\\.windows\\.net',
  '\\.kusto\\.net',
].join('|');
const markerRegex = new RegExp(pattern, 'gi');

const selfPath = path.resolve(fileURLToPath(import.meta.url));

// PowerShell -like also supported [abc] character classes; this supports * and ? only, which is
// what the usage above documents and what every in-repo invocation uses.
const excludeRegexes = excludes.map(
  (g) =>
    new RegExp(
      '^' + g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*').replace(/\\\?/g, '.') + '$',
      'i'
    )
);

function shouldExclude(fullPath) {
  if (!includeSelf && fullPath.toLowerCase() === selfPath.toLowerCase()) return true;
  return excludeRegexes.some((r) => r.test(fullPath));
}

function isRegularFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    // A dangling symlink is the one skip the original also made. Anything else means the gate
    // could not look at a file it was asked to scan, which must not pass silently.
    if (e.code === 'ENOENT' || e.code === 'ELOOP') return false;
    usage(`cannot stat "${p}": ${e.message}`);
  }
}

const files = [];
// PowerShell skipped .git because Get-ChildItem ignores the Windows hidden attribute, which git
// sets on that directory. Node has no portable way to read that attribute, and skipping every
// dot-name instead would silently drop .github -- a false negative in a leak gate. Name the
// never-shipped directory instead.
const skipDirs = new Set(['.git']);

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  // Files before subdirectories, matching Get-ChildItem -Recurse -File's ordering.
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) continue;
    if (!extensions.includes(path.extname(entry.name).toLowerCase()) || shouldExclude(full)) continue;
    // Get-ChildItem -File enumerated regular files only. Reading a FIFO would block the gate
    // forever, and a symlink has to be resolved before its target can be classified.
    if (!isRegularFile(full)) continue;
    files.push(full);
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !skipDirs.has(entry.name)) walk(path.join(dir, entry.name));
  }
}

for (const p of paths) {
  if (!fs.existsSync(p)) {
    console.error(`Path not found: ${p}`);
    process.exit(2);
  }
  const full = path.resolve(p);
  if (fs.statSync(full).isDirectory()) walk(full);
  else if (!shouldExclude(full)) files.push(full);
}

// .NET's StreamReader detected the byte-order mark, so the PowerShell gate read UTF-16 and UTF-32
// files as text. Decoding those as UTF-8 yields NUL-separated characters that no marker can match,
// which would make the gate silently pass a file containing a leak.
// UTF-32 LE must be tested before UTF-16 LE: its BOM starts with the same two bytes.
// Returns the encoding and the BOM length to skip, judged from the first bytes of the file.
function detectEncoding(head) {
  const b = (n) => head[n];
  if (head.length >= 4 && b(0) === 0xff && b(1) === 0xfe && b(2) === 0x00 && b(3) === 0x00) return { kind: 'utf32le', skip: 4 };
  if (head.length >= 4 && b(0) === 0x00 && b(1) === 0x00 && b(2) === 0xfe && b(3) === 0xff) return { kind: 'utf32be', skip: 4 };
  if (head.length >= 2 && b(0) === 0xff && b(1) === 0xfe) return { kind: 'utf16le', skip: 2 };
  if (head.length >= 2 && b(0) === 0xfe && b(1) === 0xff) return { kind: 'utf16be', skip: 2 };
  if (head.length >= 3 && b(0) === 0xef && b(1) === 0xbb && b(2) === 0xbf) return { kind: 'utf8', skip: 3 };
  // A BOM-less UTF-16 file has nothing to detect, and the oracle missed it too. Sniff instead:
  // interleaved NULs in a file whose extension says "text" mean wide characters, and decoding
  // those as UTF-8 would leave a leak unmatched. This is the one place the port scans more than
  // the script it replaces, because the alternative is a silent false negative.
  const probe = head.subarray(0, 512);
  let nulsAtEven = 0;
  let nulsAtOdd = 0;
  for (let i = 0; i < probe.length; i++) {
    if (probe[i] !== 0x00) continue;
    if (i % 2 === 0) nulsAtEven++;
    else nulsAtOdd++;
  }
  if (nulsAtEven + nulsAtOdd > probe.length / 4) {
    // ASCII in UTF-16LE puts the NUL in the high byte, i.e. at odd offsets; BE is the mirror.
    return { kind: nulsAtOdd >= nulsAtEven ? 'utf16le' : 'utf16be', skip: 0 };
  }
  return { kind: 'utf8', skip: 0 };
}

// An incremental decoder: a character split across two reads is held back until it is complete.
// A stray trailing byte that cannot form a whole UTF-16 or UTF-32 unit is dropped.
function createDecoder(kind) {
  if (kind === 'utf8' || kind === 'utf16le') {
    const decoder = new StringDecoder(kind);
    return (chunk) => decoder.write(chunk);
  }
  const unit = kind === 'utf16be' ? 2 : 4;
  const utf16 = new StringDecoder('utf16le');
  let carry = Buffer.alloc(0);
  return (chunk) => {
    const all = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const usable = all.length - (all.length % unit);
    carry = Buffer.from(all.subarray(usable));
    // swap16 mutates in place, so swap a copy.
    if (kind === 'utf16be') return utf16.write(Buffer.from(all.subarray(0, usable)).swap16());
    let out = '';
    for (let i = 0; i < usable; i += 4) {
      const cp = kind === 'utf32le' ? all.readUInt32LE(i) : all.readUInt32BE(i);
      out += cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD';
    }
    return out;
  };
}

const CHUNK_BYTES = 64 * 1024;
// A line longer than WINDOW_CHARS is matched in windows, so a file with no line breaks (minified
// JSON) cannot outgrow the heap either. Each window keeps its last OVERLAP_CHARS for the next one,
// so a marker that straddles two windows is still seen whole if it is at most OVERLAP_CHARS long.
// Every marker is a few dozen characters except "PR <number>", whose whitespace run is unbounded;
// inside a line over WINDOW_CHARS, a run longer than OVERLAP_CHARS can be split and missed. That
// is the price of bounded memory, and such a run is not a PR reference anyone wrote.
const WINDOW_CHARS = 1024 * 1024;
const OVERLAP_CHARS = 4096;

// Streams a file line by line (File.ReadLines did, so a large generated file under a caller's
// --path cannot exhaust the heap). File.ReadLines treats a lone CR as a line break too; /\r?\n/
// would fold a CR-only file into one line and report every hit at line 1.
//
// scan(text, lineNumber, from, until) reports the matches that start in [from, until) and returns
// where the next window must resume. A whole line arrives with until = Infinity. A window of a
// longer line arrives with a finite until; the next window starts one character before the
// resume point, at from = 1, so that character gives \b its context.
function forEachLine(file, scan) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(CHUNK_BYTES);
    let read = fs.readSync(fd, buf, 0, CHUNK_BYTES, null);
    const { kind, skip } = detectEncoding(buf.subarray(0, read));
    const decode = createDecoder(kind);
    // The unfinished line, as fragments: joining once per line avoids re-flattening a growing
    // string on every read.
    let parts = [];
    let length = 0;
    let from = 0;
    let lineNumber = 1;
    let heldCR = false;
    const endLine = (last) => {
      parts.push(last);
      scan(parts.join(''), lineNumber++, from, Infinity);
      parts = [];
      length = 0;
      from = 0;
    };
    const lineBreak = /\r\n|\r|\n/g;
    let text = decode(buf.subarray(Math.min(skip, read), read));
    for (;;) {
      const more = read > 0;
      if (heldCR) text = `\r${text}`;
      // A CR at the end of what has been read may be the first half of a CRLF.
      heldCR = more && text.endsWith('\r');
      if (heldCR) text = text.slice(0, -1);
      let start = 0;
      lineBreak.lastIndex = 0;
      for (let m; (m = lineBreak.exec(text));) {
        endLine(text.slice(start, m.index));
        start = lineBreak.lastIndex;
      }
      if (start < text.length) {
        parts.push(text.slice(start));
        length += text.length - start;
      }
      if (length > WINDOW_CHARS) {
        const window = parts.join('');
        const resume = scan(window, lineNumber, from, window.length - OVERLAP_CHARS);
        parts = [window.slice(resume - 1)];
        length = parts[0].length;
        from = 1;
      }
      if (!more) break;
      read = fs.readSync(fd, buf, 0, CHUNK_BYTES, null);
      text = read > 0 ? decode(buf.subarray(0, read)) : '';
    }
    endLine('');
  } finally {
    fs.closeSync(fd);
  }
}

// Emoji and pictographs, which the toolkit's text must not contain: the ranges, plus anything
// shown as emoji by default (Emoji_Presentation, e.g. U+231A). Neither covers the house style's
// em dash, Arrows block or multiplication sign.
const emojiRegex = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]|\p{Emoji_Presentation}/gu;
// The code point, not the character: a console without an emoji font shows only a box.
const codePoint = (character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
const checks = [
  { regex: markerRegex, describe: (text) => text, allowed: (text) => allowlist.has(text.toLowerCase()) },
  {
    regex: emojiRegex,
    describe: (text) => `emoji ${codePoint(text)}`,
    allowed: (text) => allowlist.has(text.toLowerCase()) || allowlist.has(codePoint(text).toLowerCase()),
  },
];

let matchCount = 0;
for (const file of files) {
  forEachLine(file, (text, lineNumber, from, until) => {
    let resume = until;
    const hits = [];
    for (const { regex, describe, allowed } of checks) {
      regex.lastIndex = from;
      for (let m; (m = regex.exec(text));) {
        if (m.index >= until) break;
        // A match that runs past the window's end must not be found again, in part, by the next one.
        resume = Math.max(resume, m.index + m[0].length);
        if (allowed(m[0])) continue;
        hits.push([m.index, describe(m[0])]);
      }
    }
    for (const [, hit] of hits.sort((a, b) => a[0] - b[0])) {
      console.log(`${file}:${lineNumber}: ${hit}`);
      matchCount++;
    }
    return resume;
  });
}

process.exitCode = matchCount > 0 ? 1 : 0;
