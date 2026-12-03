#!/usr/bin/env node
// Report whether a consumer repo's pinned copilot-toolkit version is behind upstream.
//
// Read-only check. Auto-detects which distribution mode the consumer uses for the
// .copilot-toolkit/ mount and prints the currently pinned tag, the latest upstream release tag,
// and any intermediate tags between them.
//
// It also lists stale references: paths under the mount, named in the consumer's own tracked
// files, that the pinned version does not have. The toolkit never edits those files, so a path
// copied from an older template keeps naming a helper that moved. Scanned: tracked markdown, YAML
// and script files up to 1 MiB, plus JSON config under .vscode/ and .github/ and package.json.
// A <mount>/build/... reference must name a file listed in build/provenance.json (read as data);
// any other <mount>/... reference must exist in the mount. Root-relative spellings (optionally
// with ./) and markdown links with ../ that lead back to the root are both read. Paths with
// placeholders (<name>, {x}, *, ...) are skipped. The scan is local, so it is reported even when
// the upstream query fails. Stale references are findings, not errors: no exit code changes.
//
// Mode detection (in order):
//   sync       - the lockfile exists at the consumer root (retired mode; the report points to migration)
//   submodule  - .gitmodules at the consumer root has a mount-path entry
//   vendored   - the mount holds build/provenance.json and is not a Git checkout
//   none       - no marker found (error)
//
// The script never mutates anything. It does not pull, fetch, sync, update submodule pointers,
// write release notes, or change configuration. It is safe to run from any shell at any time.
//
// Sync mode by design carries no upstream awareness in the consumer's daily workflow -- only the
// operator who already knows the upstream URL should run this script. That is why this is a
// maintainer-side check, not an automated gate.
//
// Usage:
//   node scripts/toolkit-check.mjs
//   node scripts/toolkit-check.mjs --consumer-root C:\dev\codeSmith
//
// Options:
//   --consumer-root <path>  consumer repo root (the directory containing the mount). Default '.'.
//   --repo <url>            upstream git URL. Default the canonical copilot-toolkit repo.
//   --mount-path <path>     mount directory inside the consumer repo. Default '.copilot-toolkit'.
//   --lock-file <path>      sync-mode lockfile inside the consumer repo.
//                           Default '.copilot-toolkit/.sync-lock'.
//
// Exit codes:
//   0    success (report printed; check the output for behind-ness)
//   1    error (no consumer mount detected, git failure, malformed lockfile)
//   2    bad usage (invalid parameter)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';

function usage(message) {
  console.error(`[toolkit-check] ${message}`);
  process.exit(2);
}

// PowerShell's parameter binder rejected an unknown or valueless parameter, and this script
// documents exit 2 for exactly that.
let values;
try {
  ({ values } = parseCli(process.argv.slice(2), {
    options: Object.fromEntries(['consumer-root', 'repo', 'mount-path', 'lock-file'].map((name) => [name, { type: 'string' }])),
  }));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  usage(error.message);
}
for (const [name, value] of Object.entries(values)) {
  if (value === '') usage(`--${name} requires a value.`);
}
const arg = (flag, def) => values[flag.slice(2)] ?? def;

const consumerRoot = arg('--consumer-root', '.');
const canonicalRepo = 'https://github.com/test3207/copilot-toolkit.git';
const repo = arg('--repo', canonicalRepo);
const mountPath = arg('--mount-path', '.copilot-toolkit');
const lockFile = arg('--lock-file', '.copilot-toolkit/.sync-lock');

// Everything this script prints is a report for a human, on stdout, as Write-Host was.
const say = (msg) => console.log(`[toolkit-check] ${msg}`);

// Returns null instead of throwing, so callers can treat a non-zero git as "unknown" rather than
// as a fatal error. The two call sites that must be fatal check for null themselves.
let lastGitStatus = 0;
let gitMissing = false;
let gitTimedOut = false;
function git(args, opts = {}) {
  try {
    const out = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true,
      // An unreachable or auth-prompting remote must not hang the check.
      timeout: 60000,
      ...opts,
    });
    lastGitStatus = 0;
    return out;
  } catch (e) {
    if (e.code === 'ENOENT') gitMissing = true;
    // execFileSync reports a timeout by killing the child, so there is a signal and no exit code.
    gitTimedOut = e.code === 'ETIMEDOUT' || (e.signal != null && e.status == null);
    lastGitStatus = typeof e.status === 'number' ? e.status : 1;
    return null;
  }
}

if (!fs.existsSync(consumerRoot) || !fs.statSync(consumerRoot).isDirectory()) {
  say(`ConsumerRoot '${consumerRoot}' is not a directory.`);
  process.exit(2);
}

const rootFull = fs.realpathSync(path.resolve(consumerRoot));
const lockFull = path.join(rootFull, lockFile);
const mountFull = path.join(rootFull, mountPath);
const gmFull = path.join(rootFull, '.gitmodules');

const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();
const isDir = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();

// --- mode detection ------------------------------------------------------

let mode = null;
let currentTag = null;
let currentCommit = null;

if (isFile(lockFull)) {
  mode = 'sync';
  for (const line of fs.readFileSync(lockFull, 'utf8').split(/\r?\n/)) {
    if (line === '---') break;
    // PowerShell -match is case-insensitive by default; keep that.
    const tag = /^tag=(.+)$/i.exec(line);
    if (tag) currentTag = tag[1].trim();
    const commit = /^commit=(.+)$/i.exec(line);
    if (commit) currentCommit = commit[1].trim();
  }
  if (!currentTag) {
    say(`Lockfile '${lockFull}' has no tag= line. Malformed.`);
    process.exit(1);
  }
} else if (isFile(gmFull) && isDir(mountFull)) {
  const key = `^submodule\\.${mountPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.path$`;
  if (git(['config', '-f', gmFull, '--get-regexp', key])) {
    mode = 'submodule';
    const describe =
      git(['describe', '--tags', '--exact-match'], { cwd: mountFull }) ||
      git(['describe', '--tags'], { cwd: mountFull });
    currentTag = describe ? describe.trim() : '<unknown>';
    const head = git(['rev-parse', '--short', 'HEAD'], { cwd: mountFull });
    // The PowerShell version threw here when rev-parse produced nothing, which is the right
    // outcome: an uninitialized submodule has no pinned version to report on, and continuing
    // would print a confident DIVERGED for a mount that is not usable.
    if (head === null) {
      say(`'${mountFull}' is registered in .gitmodules but has no checked-out commit.`);
      say('  Run: git submodule update --init');
      process.exit(1);
    }
    currentCommit = head.trim();
  }
}

const provenanceFull = path.join(mountFull, 'build', 'provenance.json');
let vendoredCommit = null;
if (!mode && isFile(provenanceFull) && !fs.existsSync(path.join(mountFull, '.git'))) {
  mode = 'vendored';
  try {
    vendoredCommit = JSON.parse(fs.readFileSync(provenanceFull, 'utf8')).sourceCommit;
  } catch {}
  if (typeof vendoredCommit !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(vendoredCommit)) {
    say(`'${provenanceFull}' has no valid sourceCommit. Malformed.`);
    process.exit(1);
  }
  currentCommit = vendoredCommit.slice(0, 7);
}

if (!mode) {
  if (gitMissing) {
    say('git was not found on PATH, so submodule mode could not be detected.');
    process.exit(1);
  }
  say(`No copilot-toolkit consumer mount detected at '${rootFull}'.`);
  say(`  Expected '${lockFile}' (sync mode), a '${mountPath}' entry in .gitmodules (submodule mode)`);
  say(`  or '${mountPath}/build/provenance.json' (vendored mode).`);
  process.exit(1);
}

if (mode === 'sync') {
  say('Sync mode is retired and provides no usable runtime. Follow "Migrating from sync mode" in INSTALL.md,');
  say('then install the copilot-toolkit plugin, mount the submodule or vendor the package.');
}

// --- stale references in the consumer's own files ------------------------
// Local only, so it is collected before the network query and printed even when that fails.

// Where a consumer writes instructions and recipes. Data files are left out (review dumps and logs
// quote old paths without anyone following them), except JSON config under .vscode/ and .github/
// and package.json scripts.
const TEXT_EXTENSIONS = new Set(['.md', '.mdc', '.yml', '.yaml', '.ps1', '.psm1', '.sh', '.cmd', '.bat',
  '.mjs', '.cjs', '.js', '.ts']);
const isConfigJson = (file) => /\.jsonc?$/i.test(file) && (/^\.(vscode|github)\//.test(file) || path.posix.basename(file) === 'package.json');
const MAX_SCAN_BYTES = 1024 * 1024;
// The build writes these next to the payload; provenance does not list them.
const GENERATED = ['build/provenance.json', 'build/.gitignore'];

// The pinned runtime's file list, read as data from build/provenance.json (never by running the
// mount's code). Returns null when there is no readable provenance.
function builtPayload() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(mountFull, 'build', 'provenance.json'), 'utf8'));
    if (!Array.isArray(manifest.payload)) return null;
    return { paths: manifest.payload.map((entry) => entry.path).filter((p) => typeof p === 'string'), sourceCommit: manifest.sourceCommit };
  } catch {
    return null;
  }
}

function collectStale() {
  if (mode === 'sync') return [];
  const listed = git(['ls-files', '-z', '--cached'], { cwd: rootFull, maxBuffer: 64 * 1024 * 1024 });
  if (listed === null) {
    return [`Stale refs    : not checked (git ls-files failed with exit ${lastGitStatus}; is '${rootFull}' a Git work tree git trusts?)`];
  }
  const built = builtPayload();
  const notes = [];
  if (!built) {
    notes.push(`                No ${mountPath}/build/provenance.json, so build/ paths are checked on disk; run init --build first.`);
  } else if (mode === 'submodule') {
    const head = git(['rev-parse', 'HEAD'], { cwd: mountFull });
    if (head && built.sourceCommit && head.trim() !== built.sourceCommit) {
      notes.push(`                The built runtime is from ${String(built.sourceCommit).slice(0, 7)}, not the checkout ${head.trim().slice(0, 7)}; run init --build, then check again.`);
    }
  }
  const mountRel = mountPath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  const mountPattern = mountRel.split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  // Root-relative (optionally ./ or .\, as in a command run from the root) or file-relative with
  // ../ segments (a markdown link from a subdirectory).
  const reference = new RegExp(`(?<![\\w./\\\\-])((?:\\.\\.?[\\\\/])*)${mountPattern}[\\\\/]([^\\s"'\`)\\]>,;|]+)`, 'g');
  const resolves = (rel) => {
    if (built && (rel === 'build' || rel.startsWith('build/'))) {
      return rel === 'build' || GENERATED.includes(rel) || built.paths.some((file) => file === rel || file.startsWith(`${rel}/`));
    }
    return fs.existsSync(path.join(mountFull, rel));
  };
  const stale = [];
  let scanned = 0;
  let unreadable = 0;
  for (const file of listed.split('\0')) {
    if (!file || file === mountRel || file.startsWith(`${mountRel}/`)) continue;
    if (!TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()) && !isConfigJson(file)) continue;
    const full = path.join(rootFull, file);
    let text;
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch {
      unreadable++;
      continue;
    }
    scanned++;
    text.split(/\r\n|\r|\n/).forEach((line, index) => {
      // A markdown link often spells the same path as its text and its target.
      const seen = new Set();
      for (const match of line.matchAll(reference)) {
        // A ../ prefix is relative to the file; it must lead back to the consumer root. Backslashes
        // are separators here on every platform.
        if (match[1].includes('..') && path.resolve(path.dirname(full), match[1].replace(/\\/g, '/')) !== rootFull) continue;
        // Drop emphasis only when it mirrors the characters in front (**path**), so a trailing glob
        // star stays a placeholder; test placeholders before trimming sentence punctuation, which
        // would turn "..." into nothing; then drop a :line suffix and a #fragment.
        if (/\.\.\./.test(match[2])) continue;
        // Sentence punctuation after the closing emphasis (**path**.) would hide it from the check.
        const unpunctuated = match[0].replace(/[.:?!]+$/, '');
        const trail = unpunctuated.match(/[*_]+$/)?.[0] ?? '';
        const emphasis = trail && line.slice(match.index - trail.length, match.index) === trail;
        const shown = emphasis ? unpunctuated.slice(0, -trail.length) : match[0];
        const cut = match[0].length - shown.length;
        const raw = cut > 0 ? match[2].slice(0, -cut) : match[2];
        if (/[<>{}*$]/.test(raw)) continue;
        const rel = raw.replace(/\\/g, '/').replace(/[.:?!]+$/, '').replace(/(?::\d+(?:-\d+)?)+$/, '').split('#')[0].split('?')[0].replace(/\/+$/, '');
        if (seen.has(rel) || resolves(rel)) continue;
        seen.add(rel);
        stale.push(`  ${file}:${index + 1}: ${shown.replace(/[.:?!]+$/, '')}`);
      }
    });
  }
  const skipped = unreadable > 0 ? `; ${unreadable} unreadable file(s) skipped` : '';
  if (stale.length === 0) return [`Stale refs    : none (${scanned} tracked text files scanned${skipped})`, ...notes];
  return [
    `Stale refs    : ${stale.length} reference(s) to ${mountRel}/ name a path the pinned version does not have${skipped}`,
    ...stale,
    ...notes,
    `                Runtime calls belong under ${mountRel}/build/; see "Scenario 3: Upgrade to a newer release" in INSTALL.md.`,
  ];
}

const staleReport = collectStale();
function printStale() {
  if (staleReport.length === 0) return;
  console.log('');
  for (const line of staleReport) console.log(line);
}

// --- upstream tag list ---------------------------------------------------

say(`Querying upstream tags (${repo}) ...`);
// Without --refs, annotated tags also list their peeled commit as "<tag>^{}".
const lsRemote = git(['ls-remote', '--tags', repo, 'refs/tags/v*']);
if (lsRemote === null) {
  if (gitMissing) say('git was not found on PATH.');
  else if (gitTimedOut) say('git ls-remote timed out after 60s. The remote is unreachable or is waiting for credentials.');
  else say(`git ls-remote failed (exit ${lastGitStatus}). Check network / repo URL.`);
  printStale();
  process.exit(1);
}

const upstreamTags = [];
const tagCommits = new Map();
for (const line of lsRemote.split(/\r?\n/)) {
  const m = /^([0-9a-f]+)\s+refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/i.exec(line);
  if (!m) continue;
  if (!m[3]) upstreamTags.push(m[2]);
  if (m[3] || !tagCommits.has(m[2])) tagCommits.set(m[2], m[1].toLowerCase());
}

if (upstreamTags.length === 0) {
  say('Upstream has no vX.Y.Z tags. Check the repo URL.');
  printStale();
  process.exit(1);
}

const parts = (t) => t.slice(1).split('.').map(Number);
const sorted = upstreamTags.slice().sort((a, b) => {
  const [pa, pb] = [parts(a), parts(b)];
  return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2];
});
const latest = sorted[0];
if (mode === 'vendored') {
  // Newest first, so a commit carrying several release tags reports the highest.
  currentTag = sorted.find(tag => tagCommits.get(tag) === vendoredCommit) ?? '<untagged>';
}

// --- compare + report ----------------------------------------------------

console.log('');
console.log(`Consumer root : ${rootFull}`);
console.log(`Mode          : ${mode}`);
console.log(`Pinned tag    : ${currentTag} (${currentCommit})`);
console.log(`Upstream HEAD : ${latest}`);

if (currentTag === latest) {
  console.log('Status        : UP TO DATE');
} else if (sorted.indexOf(currentTag) < 0) {
  console.log(`Status        : DIVERGED -- pinned tag '${currentTag}' is not in the upstream tag list.`);
  console.log('                (Possible reasons: tag deleted upstream; consumer pinned to a pre-release / fork tag.)');
  console.log('');
  console.log('Latest 5 upstream tags:');
  for (const t of sorted.slice(0, 5)) console.log(`  ${t}`);
} else {
  const behind = sorted.slice(0, sorted.indexOf(currentTag));
  console.log(`Status        : BEHIND BY ${behind.length} TAG(S)`);
  console.log('');
  console.log('Tags between pinned and latest (newest first):');
  for (const t of behind) console.log(`  ${t}`);

  console.log('');
  console.log('To upgrade:');
  if (mode === 'sync') {
    console.log(`  Migrate from sync mode first (see the notice above), then install ${latest}.`);
  } else if (mode === 'vendored') {
    const packaged = isFile(path.join(mountFull, 'install', 'vendor-package.mjs'));
    if (!packaged) {
      console.log(`  Download install/vendor-package.mjs from ${latest} to the consumer root; see "Install as a vendored package" in INSTALL.md.`);
    }
    const repoOption = repo === canonicalRepo ? '' : ` --repo "${repo}"`;
    console.log(`  node ${packaged ? `${mountPath}/install/` : ''}vendor-package.mjs --ref ${latest}${repoOption}`);
    console.log(`  git add ${mountPath} .vscode/settings.json`);
    console.log(`  git commit -m "Upgrade vendored copilot-toolkit -> ${latest}"`);
  } else {
    console.log(`  git -C ${mountPath} fetch --tags`);
    console.log(`  git -C ${mountPath} checkout ${latest}`);
    console.log(`  node ${mountPath}/install/init.mjs --build`);
    console.log(`  git add ${mountPath}`);
    console.log(`  git commit -m "Upgrade copilot-toolkit submodule -> ${latest}"`);
  }
}

printStale();
