#!/usr/bin/env node
// pr-review-worktree.mjs -- deterministic worktree glue for pr-review: setup (Steps 3-4), resolve-paths
// (Step 6) and cleanup (Step 9.3).
//
// Creates an isolated, SEARCHABLE git worktree of the PR source branch so a review never
// mutates the user's working tree and parallel reviews of DIFFERENT PRs don't collide.
//
// Two-mode aware: every git call runs against {repo-path} via `git -C`, so it works whether
// the reviewed repo is the workspace root (plugin mode, path ".") or a git submodule
// (L2 mode, path "repos/<name>").
//
// The worktree lands at a NON-ignored, in-workspace path (workspace search tools
// only reach in-workspace, non-ignored files) so subagents can search it directly -- no
// ignored-files options. Review OUTPUT artifacts stay under the self-ignored pr-review/ tree.
//
// Leftover lifecycle: every setup gets a new leaf pr-review-worktree/<repo>/<prId>/<UTC yyyyMMddHHmmss>-<4 hex>
// and never reuses one, so a leftover never blocks a later review and deletion can stay best effort.
// Cleanup deletes the PR's leaves; a leaf it cannot delete (a process still holds a file in it) gets a
// .gitignore of `*`, which hides the leftover from git status and workspace search. Setup deletes every
// leaf of the same PR, and the leaves of other PRs and repos once the time in their name is older than
// LEAF_TTL_MS. Legacy `worktree` / `worktree-N` leaves carry no time and are deleted on sight. The script
// does not guarantee that no leftover remains and does not coordinate concurrent reviews of the same PR.
//
// git is invoked with execFileSync + an args ARRAY (no shell), so there is no cross-platform
// quoting/escaping hazard.
//
// Optional, OPT-IN enrichment (TRUSTED repos only -- default OFF): a `worktree` config block
// { submodules: false|true|"recursive", setup: ["npm ci", ...] } can init submodules and run
// build/setup commands inside the worktree so subagents get type info + deep submodule diffs.
// Precedence L3 > L2 > default OFF: the reviewed repo's OWN .github/pr-review.json (read from the
// BASE checkout, so a PR cannot inject commands) wins; else the caller-resolved --config file
// (L2 registry); else off. Enrichment runs `git submodule update` (CVE-2018-11235 recursive-clone
// RCE surface) and arbitrary `setup` shell commands (postinstall RCE surface) -- ONLY enable for
// repos you trust. Any enrichment failure DEGRADES (adds a warning) and never blocks the review.
//
// The worktree is checked out at origin/<source>. A provider whose PR head can live outside the
// source branch (a GitHub fork PR, or a merged PR whose branch was deleted) passes --source-ref, a
// ref on origin that always names the head (GitHub: pull/<prId>/head); the script then resolves that
// ref with ls-remote, fetches it, and uses the commit it named.
//
// Usage:
//   setup:   node pr-review-worktree.mjs setup   --repo-path <p> --repo <name> --pr-id <id> --source <branch> --target <branch> [--source-ref <ref>] [--config <json-file>]
//   cleanup: node pr-review-worktree.mjs cleanup --repo-path <p> --repo <name> --pr-id <id>
//   resolve-paths: node pr-review-worktree.mjs resolve-paths --repo-path <p> --worktree <abs path> --toolkit-root <dir> --entries <json-file>
//
// resolve-paths (Step 6) decides which copy each coding-standards / design-docs entry names. --entries is a
// JSON array of path entries ({toolkit-root}/..., workspace-relative, `*` within one segment). A file of the
// reviewed repo, however the entry reaches it (`./`, `..`, a `*` in the repo path), is read as the PR leaves
// it, from the worktree, not from the shared checkout (which may lack the PR's edits or sit on another branch).
// A file there that the reviewed repo does not track (a submodule's file, an untracked or ignored file) is read
// from the workspace, the only place it exists; a tracked file the PR deleted or renamed is missing.
// {toolkit-root} entries keep the placeholder.
//
// stdout (setup) = one JSON object:
//   { worktree, searchGlob, outDir, diffFile, changedFiles, additions, deletions,
//     submoduleBumps: [{ path, from, to, commits? }], enrichment: {...}, warnings: [] }
// stdout (cleanup) = one JSON object:
//   { removed: boolean, paths: string[],
//     leaked?: [{ path, error, hidden: boolean }], errors?: [{ path, error }], hint?: string }
// stdout (resolve-paths) = one JSON object, entries in order, each `*` expanded in name order:
//   { resolved: [{ entry, path, listed, from: "worktree"|"workspace"|"toolkit" }], missing: string[] }
//   `path` is what a reader opens (absolute for a worktree file); `listed` is the entry normalized and expanded,
//   workspace-relative when it lies in the workspace (a toolkit path keeps {toolkit-root}), for posting.
// Every path on stdout uses `/` separators, also on Windows, the form the docs and the list entries use.
// Exit: 0 = ok; 1 = usage/precondition error; 2 = git setup failure (worktree unavailable / fetch / add).

import { execFileSync, execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, rmdirSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, parse, posix, resolve, relative, sep } from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';

// Lower bound: the longest review plus any enrichment build it runs. A leftover is harmless once
// hidden, so a wider value costs nothing but disk.
const LEAF_TTL_MS = 24 * 60 * 60 * 1000;
const LEAF_NAME_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-[0-9a-f]{4}$/;
const LEGACY_LEAF_NAME_RE = /^worktree(-\d+)?$/;
const LEAF_NAME_ATTEMPTS = 5;
const DELETE_RETRIES = 5;
const DELETE_RETRY_MS = 200;
// Windows file names are case-insensitive: entry matching, globbing and git pathspecs fold case there.
const FOLD_CASE = process.platform === 'win32';

// A native path in the `/` form of every path on stdout.
const toSlash = (p) => p.split(sep).join('/');

function fail(code, message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(code);
}

let cli;
try {
  cli = parseCli(process.argv.slice(2), {
    options: Object.fromEntries(['repo-path', 'repo', 'pr-id', 'source', 'target', 'source-ref', 'config', 'worktree', 'toolkit-root', 'entries']
      .map((name) => [name, { type: 'string' }])),
    positionals: [0, 1],
  });
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  fail(1, error.message);
}
const arg = (flag, def) => cli.values[flag.slice(2)] || def;
const command = cli.positionals[0];
const repoPath = arg('--repo-path', '.');
const repo = arg('--repo');
const prId = arg('--pr-id');

if (command === 'resolve-paths') {
  const worktree = arg('--worktree');
  const toolkitRoot = arg('--toolkit-root');
  const entriesFile = arg('--entries');
  if (!worktree || !toolkitRoot || !entriesFile) fail(1, 'resolve-paths needs --worktree, --toolkit-root and --entries');
  if (!isAbsolute(worktree) || !existsSync(worktree)) fail(1, `--worktree must be an existing absolute path: ${worktree}`);
  const entries = readJson(resolve(process.cwd(), entriesFile));
  if (!Array.isArray(entries) || !entries.every((e) => typeof e === 'string')) fail(1, `--entries must be a JSON array of strings: ${entriesFile}`);
  console.log(JSON.stringify(resolveEntries(entries, worktree, toolkitRoot)));
  process.exit(0);
}
if (!command || !['setup', 'cleanup'].includes(command)) {
  fail(1, 'first arg must be "setup", "cleanup" or "resolve-paths"');
}
if (!repo || !prId) {
  fail(1, '--repo and --pr-id are required');
}
// These build filesystem paths that reach rmSync(recursive) -- reject separators / traversal (defense-in-depth).
if (/[/\\]|\.\./.test(repo) || /[/\\]|\.\./.test(prId)) {
  fail(1, '--repo and --pr-id must not contain path separators or ".."');
}

// prDir is the per-PR container; the actual worktree leaf is allocated inside it by P1.
const prDir = resolve(process.cwd(), 'pr-review-worktree', repo, prId);
// Output artifacts live under the self-ignored pr-review/ tree (relative to workspace root).
const outDir = resolve(process.cwd(), 'pr-review', repo, prId);
const diffFile = resolve(outDir, 'diff.txt');

// git via execFileSync -- args as an array, NO shell -> no quoting/escaping hazard.
function git(args) {
  return execFileSync('git', ['-C', repoPath, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
}
function gitTry(args) {
  try { return { ok: true, out: git(args).toString() }; }
  catch (e) { return { ok: false, out: (e.stdout || '').toString(), err: (e.stderr || e.message || '').toString() }; }
}

// git against an ARBITRARY dir (the worktree or a nested submodule), not {repoPath}.
function gitAt(dir, args) {
  try {
    return { ok: true, out: execFileSync('git', ['-C', dir, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    }).toString() };
  } catch (e) { return { ok: false, out: (e.stdout || '').toString(), err: (e.stderr || e.message || '').toString() }; }
}

const isLeafName = (name) => LEAF_NAME_RE.test(name) || LEGACY_LEAF_NAME_RE.test(name);

// Creation time encoded in a leaf name, or null for a legacy name. A file mtime cannot stand in:
// editors and indexers keep writing into a leftover tree, so a genuine leak looks as fresh as a new leaf.
function leafCreatedMs(name) {
  const m = LEAF_NAME_RE.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

function newLeafName() {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

// Best effort; returns null once the leaf is gone, else { path, error, hidden }. The .git pointer goes
// first so a survivor is not a nested repository, which git status lists whatever the leaf ignores.
// The .gitignore is written AFTER the failed delete, which would otherwise have removed it, and only
// into a leaf being discarded -- a hidden live tree would make every subagent search come back empty.
function removeLeaf(leafDir) {
  // Deregister in the repository that owns the leaf; for another repo's leaf that is not {repoPath}.
  const common = existsSync(resolve(leafDir, '.git')) ? gitAt(leafDir, ['rev-parse', '--git-common-dir']) : { ok: false };
  if (common.ok && common.out.trim()) {
    try {
      execFileSync('git', ['--git-dir', resolve(leafDir, common.out.trim()), 'worktree', 'remove', '--force', leafDir], {
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch { /* best effort */ }
  } else {
    gitTry(['worktree', 'remove', '--force', leafDir]);
  }
  try { rmSync(resolve(leafDir, '.git'), { force: true }); } catch { /* best effort */ }
  let error = null;
  try { rmSync(leafDir, { recursive: true, force: true, maxRetries: DELETE_RETRIES, retryDelay: DELETE_RETRY_MS }); }
  catch (e) { error = (e.message || String(e)).slice(0, 200); }
  if (!existsSync(leafDir)) return null;
  // The checkout came from the PR, so a surviving .gitignore may be a symlink to a file outside the leaf:
  // unlink it (never followed) and create the new one exclusively, which refuses any existing entry.
  const ignoreFile = resolve(leafDir, '.gitignore');
  let hidden = true;
  try { rmSync(ignoreFile, { force: true }); writeFileSync(ignoreFile, '*\n', { flag: 'wx' }); } catch { hidden = false; }
  return { path: toSlash(leafDir), error: error || 'directory still exists after delete (cause unknown)', hidden };
}

function listDirs(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => resolve(dir, e.name)); }
  catch { return []; }
}

// Every leaf of this PR (a re-review after an aborted run), and any other leaf whose name is older
// than LEAF_TTL_MS or carries no time. Returns the leaves that survived deletion.
function sweepLeaves() {
  const now = Date.now();
  const leftovers = [];
  for (const repoDir of listDirs(resolve(process.cwd(), 'pr-review-worktree'))) {
    for (const pd of listDirs(repoDir)) {
      let removedAny = false;
      const samePr = relative(pd, prDir) === '';
      for (const leaf of listDirs(pd)) {
        const name = basename(leaf);
        if (!isLeafName(name)) continue;
        const created = leafCreatedMs(name);
        if (!samePr && created !== null && now - created <= LEAF_TTL_MS) continue;
        const left = removeLeaf(leaf);
        if (left) leftovers.push(left); else removedAny = true;
      }
      if (removedAny && !samePr) {
        try { rmdirSync(pd); rmdirSync(repoDir); } catch { /* still in use */ }
      }
    }
  }
  return leftovers;
}

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

// ---- resolve-paths helpers (function declarations: the command runs before the setup code below) ----

// `/` separators, `.` and `..` segments folded, no trailing `/`; "" and "." both mean the workspace root.
function normEntry(p) {
  const trimmed = p.trim();
  // An absolute path is normalized natively, so `..` cannot climb past a drive or UNC share root.
  if (isAbsolute(trimmed)) {
    const full = resolve(trimmed).replace(/\\/g, '/');
    return full.length > parse(full).root.length ? full.replace(/\/+$/, '') : full;
  }
  const s = posix.normalize(trimmed.replace(/\\/g, '/')).replace(/\/+$/, '');
  return s === '' ? '.' : s;
}

// Files that `rel` names, where locate(relative path) gives the place on disk; a `*` matches within one
// segment. Returns relative paths in name order.
function expandIn(locate, rel) {
  const segments = rel.split('/').filter(Boolean);
  const caseFlag = FOLD_CASE ? 'i' : '';
  let found = [''];
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    const pattern = segment.includes('*')
      ? new RegExp(`^${segment.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`, caseFlag)
      : null;
    const next = [];
    for (const prefix of found) {
      let names = [segment];
      if (pattern) {
        try { names = readdirSync(locate(prefix)).sort().filter((name) => pattern.test(name)); } catch { names = []; }
      }
      for (const name of names) {
        const candidate = prefix ? `${prefix}/${name}` : name;
        let stat;
        try { stat = statSync(locate(candidate)); } catch { continue; }
        if (last ? stat.isFile() : stat.isDirectory()) next.push(candidate);
      }
    }
    found = next;
  });
  return segments.length ? found : [];
}

// True unless git says the reviewed repo does not track this file; a git failure counts as tracked.
function repoTracks(rel) {
  const magic = FOLD_CASE ? ':(literal,icase)' : ':(literal)';
  const listed = gitTry(['ls-files', '--', `${magic}${rel}`]);
  return !listed.ok || listed.out.trim() !== '';
}

// Name order compared segment by segment, the order expandIn walks in: `a/b` sorts before `a-c/b`.
function bySegments(a, b) {
  const [x, y] = [a.split('/'), b.split('/')];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

function resolveEntries(entries, worktree, toolkitRoot) {
  const wt = worktree.replace(/\\/g, '/').replace(/\/+$/, '');
  const fold = (s) => (FOLD_CASE ? s.toLowerCase() : s);
  const outside = (p) => p === '..' || p.startsWith('../');
  // An absolute path under the workspace is compared, and listed, in its workspace-relative form.
  const underWorkspace = (p) => {
    const rel = relative(process.cwd(), resolve(process.cwd(), p)).replace(/\\/g, '/');
    return isAbsolute(rel) || outside(rel) ? null : normEntry(rel);
  };
  const repoDir = underWorkspace(repoPath) ?? normEntry(repoPath);
  const inRepo = (p) => !outside(p) && (repoDir === '.' || fold(p) === fold(repoDir) || fold(p).startsWith(`${fold(repoDir)}/`));
  const repoRel = (p) => (repoDir === '.' ? p : p.slice(repoDir.length + 1));
  const workspace = (p) => resolve(process.cwd(), p);
  // The workspace as the PR leaves it: the reviewed repo's directory is the worktree.
  const prView = (p) => (inRepo(p) ? resolve(wt, repoRel(p)) : workspace(p));
  const resolved = [];
  const missing = [];
  const seen = new Set();
  for (const entry of entries) {
    let e = normEntry(entry);
    if (!e.startsWith('{toolkit-root}/')) e = underWorkspace(e) ?? e;
    const hits = [];
    if (e.startsWith('{toolkit-root}/')) {
      const base = resolve(process.cwd(), toolkitRoot);
      for (const rel of expandIn((p) => resolve(base, p), e.slice('{toolkit-root}/'.length))) {
        hits.push({ path: `{toolkit-root}/${rel}`, listed: `{toolkit-root}/${rel}`, from: 'toolkit' });
      }
    } else if (isAbsolute(e)) {
      const { root } = parse(e);
      for (const rel of expandIn((p) => resolve(root, p), e.slice(root.length))) hits.push({ path: root + rel, listed: root + rel, from: 'workspace' });
    } else {
      const found = new Map();
      for (const p of expandIn(prView, e)) {
        found.set(p, inRepo(p) ? { path: `${wt}/${repoRel(p)}`, listed: p, from: 'worktree' } : { path: p, listed: p, from: 'workspace' });
      }
      // The worktree holds only what the repo tracks: a submodule's file or an untracked or ignored one
      // is read from the workspace. A tracked file the PR deleted or renamed stays missing.
      const untracked = expandIn(workspace, e).filter((p) => !found.has(p) && inRepo(p) && !repoTracks(repoRel(p)));
      for (const p of untracked) found.set(p, { path: p, listed: p, from: 'workspace' });
      hits.push(...[...found.keys()].sort(bySegments).map((p) => found.get(p)));
    }
    const fresh = hits.filter((hit) => !seen.has(hit.path));
    for (const hit of fresh) seen.add(hit.path);
    if (hits.length) resolved.push(...fresh.map((hit) => ({ entry, ...hit })));
    else missing.push(entry);
  }
  return { resolved, missing };
}

function normSubmodules(v) {
  if (v === true || v === 'true') return 'true';
  if (v === 'recursive') return 'recursive';
  return 'false';
}

// Resolve the effective `worktree` config. Layer default -> L2 (--config file) -> L3 (repo's own
// .github/pr-review.json, read from the BASE checkout), so L3 wins. Returns { submodules, setup, source }.
function resolveWorktreeConfig() {
  const cfg = { submodules: 'false', setup: [], source: 'none' };
  const l2path = arg('--config', '');
  if (l2path) {
    const j = readJson(resolve(process.cwd(), l2path));
    const w = j && j.worktree ? j.worktree : j;
    if (w && typeof w === 'object') {
      if ('submodules' in w) cfg.submodules = normSubmodules(w.submodules);
      if (Array.isArray(w.setup)) cfg.setup = w.setup.filter((c) => typeof c === 'string');
      cfg.source = 'l2';
    }
  }
  const l3 = readJson(resolve(repoPath, '.github', 'pr-review.json'));
  if (l3 && l3.worktree && typeof l3.worktree === 'object') {
    const w = l3.worktree;
    if ('submodules' in w) cfg.submodules = normSubmodules(w.submodules);
    if (Array.isArray(w.setup)) cfg.setup = w.setup.filter((c) => typeof c === 'string');
    cfg.source = 'l3';
  }
  return cfg;
}

if (command === 'cleanup') {
  const removedPaths = [];
  const leaked = [];
  const errors = [];

  if (existsSync(prDir)) {
    let entries = null;
    try { entries = readdirSync(prDir, { withFileTypes: true }); }
    catch (e) { errors.push({ path: toSlash(prDir), error: (e.message || String(e)).slice(0, 200) }); }
    for (const e of (entries || []).filter((x) => x.isDirectory() && isLeafName(x.name))) {
      const leafDir = resolve(prDir, e.name);
      const left = removeLeaf(leafDir);
      if (left) leaked.push(left); else removedPaths.push(toSlash(leafDir));
    }
  }

  try { rmdirSync(prDir); } catch { /* non-empty ok */ }
  try { rmdirSync(resolve(process.cwd(), 'pr-review-worktree', repo)); } catch { /* non-empty ok */ }

  const removed = leaked.length === 0 && errors.length === 0;
  const out = { removed, paths: removedPaths };
  if (leaked.length > 0) out.leaked = leaked;
  if (errors.length > 0) out.errors = errors;
  if (leaked.length > 0) {
    out.hint = 'A process still holds files in a worktree directory, so it stays on disk. A leaked leaf with hidden: true is hidden from git status and workspace search; the next review of this PR, or any review after 24 hours, deletes it once the handles are released (restart the editor to release them now).';
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

// ---- setup ----
const source = arg('--source');
const target = arg('--target');
// Read directly: arg() turns an empty value into undefined, and `--source-ref=` must not fall back to
// the branch fetch.
const sourceRef = cli.values['source-ref'];
if (!source || !target) {
  fail(1, 'setup requires --source and --target');
}
// It reaches git as one argument; a leading dash or a refspec colon must not change what git does.
if (sourceRef !== undefined && (!/^(?:refs\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(sourceRef) || sourceRef.startsWith('-') || sourceRef.includes('..'))) {
  fail(1, `--source-ref must be a ref name such as pull/42/head, got "${sourceRef}"`);
}

const warnings = [];

// HARD REQUIREMENT: git worktree must be available (git >= 2.5). No fallback.
if (!gitTry(['worktree', 'list']).ok) {
  fail(2, 'git worktree unavailable -- pr-review requires git >= 2.5');
}

// Scaffold the self-ignored OUTPUT tree (diff.txt etc. land here regardless of provider overrides).
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(process.cwd(), 'pr-review', '.gitignore'), '*\n');

for (const left of sweepLeaves()) {
  warnings.push(`leftover review worktree could not be deleted, ${left.hidden ? 'hidden from git and search by a leaf .gitignore' : 'still visible to git and search'}; a later setup retries: ${left.path} (${left.error})`);
}

mkdirSync(prDir, { recursive: true });
let worktree = null;
for (let attempt = 0; attempt < LEAF_NAME_ATTEMPTS && !worktree; attempt++) {
  const candidate = resolve(prDir, newLeafName());
  if (!existsSync(candidate)) worktree = candidate;
}
if (!worktree) {
  fail(2, `could not allocate an unused worktree path under ${prDir}`);
}

// Workspace-relative POSIX glob for search tools that take only a glob (an absolute path there matches nothing).
const searchGlob = relative(process.cwd(), worktree).replace(/\\/g, '/') + '/**';

// Fetch both refs. Source fetch is fatal (can't build the worktree); target fetch is a warning
// (diff base may be stale -- B-031 -- but the worktree still builds).
let sourceCommit = `origin/${source}`;
if (sourceRef) {
  // ls-remote names the commit without touching FETCH_HEAD, which a parallel setup in the same
  // repository may overwrite between a fetch and a read.
  const wanted = sourceRef.startsWith('refs/') ? sourceRef : `refs/${sourceRef}`;
  const listed = gitTry(['--no-pager', 'ls-remote', 'origin', wanted]);
  const sha = listed.ok ? listed.out.split('\n').map((line) => line.split('\t')).find(([, name]) => name === wanted)?.[0] : undefined;
  if (!sha) {
    fail(2, `source ref '${wanted}' was not found on origin -- cannot build the review worktree${listed.ok ? '' : `: ${listed.err.trim()}`}`);
  }
  const fetched = gitTry(['--no-pager', 'fetch', 'origin', wanted]);
  if (!fetched.ok || !gitTry(['cat-file', '-e', `${sha}^{commit}`]).ok) {
    fail(2, `fetch of source ref '${wanted}' did not bring ${sha} (the PR head may have moved; run setup again): ${(fetched.err || '').trim()}`);
  }
  sourceCommit = sha;
} else {
  const fetchSource = gitTry(['--no-pager', 'fetch', 'origin', source]);
  if (!fetchSource.ok) {
    fail(2, `fetch of source branch '${source}' failed -- cannot build the review worktree (if the branch is gone or lives in a fork, pass the provider's --source-ref): ${fetchSource.err.trim()}`);
  }
}
const fetchTarget = gitTry(['--no-pager', 'fetch', 'origin', target]);
if (!fetchTarget.ok) {
  warnings.push(`fetch of target branch '${target}' failed -- diff base may be stale (B-031)`);
}

// Detached HEAD at the fetched source ref -- a branch can be checked out in only one worktree,
// so detaching keeps the user's own checkout of the same branch collision-free.
const add = gitTry(['worktree', 'add', '--detach', worktree, sourceCommit]);
if (!add.ok) {
  const addErr = add.err.trim();
  let addHint = '';
  if (/filename too long|max_path|longpaths/i.test(addErr)) {
    addHint = ' -- on Windows a MAX_PATH error needs core.longpaths=true';
  }
  fail(2, `git worktree add failed${addHint}: ${addErr}`);
}

// ---- Enrichment (opt-in, TRUSTED repos only; failures degrade, never block) ----
const cfg = resolveWorktreeConfig();
const enrichment = { submodules: cfg.submodules, configSource: cfg.source, submoduleUpdate: 'skipped', setup: [] };

if (cfg.submodules !== 'false') {
  const smArgs = ['submodule', 'update', '--init'];
  if (cfg.submodules === 'recursive') smArgs.push('--recursive');
  const sm = gitAt(worktree, smArgs);
  if (sm.ok) {
    enrichment.submoduleUpdate = 'ok';
  } else {
    enrichment.submoduleUpdate = 'failed';
    warnings.push(`submodule update failed (non-blocking): ${(sm.err.trim().split('\n')[0] || '').slice(0, 200)}`);
  }
}

for (const cmd of cfg.setup) {
  // Trusted, opt-in config -> shell is intentional here (commands like `npm ci`); cwd = worktree.
  try {
    execSync(cmd, { cwd: worktree, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
    enrichment.setup.push({ cmd, ok: true });
  } catch {
    enrichment.setup.push({ cmd, ok: false });
    warnings.push(`setup command failed (non-blocking): ${cmd}`);
  }
}

if (enrichment.configSource === 'none' && repoPath === '.') {
  enrichment.hint = 'No worktree enrichment configured -- add a "worktree" block ({ submodules, setup }) to .github/pr-review.json for submodule-aware + type-aware checks (trusted repos only).';
}

// Diff is computed from refs (target...source), independent of the worktree HEAD.
const range = `origin/${target}...${sourceCommit}`;
const nameOnly = gitTry(['--no-pager', 'diff', '--name-only', range]);
const changedList = nameOnly.ok ? nameOnly.out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
writeFileSync(resolve(outDir, 'changed-files.txt'), changedList.join('\n') + (changedList.length ? '\n' : ''));

const patch = gitTry(['--no-pager', 'diff', range]);
writeFileSync(diffFile, patch.ok ? patch.out : '');

// A failed diff (unresolved origin/{target} after a warned target fetch, or a patch over maxBuffer)
// must NOT masquerade as a clean empty review -- warn so the caller can fall back to fetchDiff.
if (!nameOnly.ok || !patch.ok) {
  const derr = ((patch.err || nameOnly.err || '').trim().split('\n')[0] || '').slice(0, 200);
  warnings.push(`diff for '${range}' failed -- diff.txt / changed-files may be EMPTY and Step 7 would analyze nothing (origin/${target} may be unresolved, or the patch exceeds maxBuffer): ${derr}`);
}

const shortstat = gitTry(['--no-pager', 'diff', '--shortstat', range]).out || '';
const additions = parseInt((shortstat.match(/(\d+) insertion/) || [])[1] || '0', 10);
const deletions = parseInt((shortstat.match(/(\d+) deletion/) || [])[1] || '0', 10);

// Submodule pointer-bump detection (cheap, always on): --raw exposes gitlink (mode 160000) changes.
const raw = gitTry(['--no-pager', 'diff', '--raw', range]).out || '';
const submoduleBumps = [];
for (const line of raw.split('\n')) {
  const m = line.match(/^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) \w+\t(.+)$/);
  if (m && (m[1] === '160000' || m[2] === '160000')) {
    submoduleBumps.push({ path: m[5], from: m[3], to: m[4] });
  }
}

// Deep submodule diff (opt-in): only once submodules were fetched via enrichment can we resolve
// the bumped from..to range into the actual commit list. Best-effort -- absent shas are skipped.
if (cfg.submodules !== 'false' && enrichment.submoduleUpdate === 'ok') {
  for (const b of submoduleBumps) {
    const subDir = resolve(worktree, b.path);
    if (!existsSync(subDir)) continue;
    const log = gitAt(subDir, ['--no-pager', 'log', '--oneline', '--no-decorate', `${b.from}..${b.to}`]);
    if (log.ok && log.out.trim()) {
      b.commits = log.out.trim().split('\n').slice(0, 50);
    }
  }
}

console.log(JSON.stringify({
  worktree: toSlash(worktree),
  searchGlob,
  outDir: toSlash(outDir),
  diffFile: toSlash(diffFile),
  changedFiles: changedList.length,
  additions,
  deletions,
  submoduleBumps,
  enrichment,
  warnings,
}));
