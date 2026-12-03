#!/usr/bin/env node
// pr-review-config.mjs -- resolve the machine-local preferences for pr-review Step 0,
// auto-provisioning a self-ignored .github/pr-review.local/ folder on first run.
//
// post-mode controls whether Step 9.2 posts the PR comment:
//   confirm (default) -- ask y/n before posting (current, safe behavior)
//   auto              -- unattended: post with no prompt (full hands-off run)
//   skip              -- never post; keep local artifacts only (dry-run)
//
// prior-comments controls whether Step 2 reads the PR's existing comments:
//   read (default)    -- fetch them and avoid repeating what they already say
//   ignore            -- clean mode: do not fetch or read them; review the diff alone
//
// Precedence, per key: CLI flag > {repo}/.github/pr-review.local/config.json > default.
//
// The local.json is MACHINE-LOCAL and NEVER committed. "auto" is an operator trust decision,
// not a repo-shared property -- if it rode into the repo, every checkout would silently inherit
// unattended posting to real PRs. So it lives only in a gitignored file or a per-call flag, and
// the safe default is always "confirm".
//
// First-run auto-init: on an interactive run (no flag) with no config present, the script
// scaffolds a SELF-IGNORED folder {repo}/.github/pr-review.local/ (config.json defaulting to
// "confirm" and "read" + a ".gitignore" of "*" so the folder ignores its own contents). This never
// touches the reviewed repo's root .gitignore. It reports firstRun:true + a notice so Step 0 can
// surface a one-time hint (three modes + the "auto" safety warning). When a --post-mode or
// --prior-comments flag IS passed (CI / unattended path) NOTHING is written -- zero-config, no repo
// mutation.
//
// git/file access runs against {repo-path} so it works whether the reviewed repo is the
// workspace root (plugin mode, path ".") or a git submodule (L2 mode, path "repos/<name>").
//
// Usage:
//   node pr-review-config.mjs resolve --repo-path <p> [--post-mode <confirm|auto|skip>] [--prior-comments <read|ignore>]
//
// stdout = one JSON object:
//   { postMode, source, priorComments, priorCommentsSource, firstRun, scaffolded, localPath, notice? }
//   (source is where postMode came from: cli | local-file | default)
// Exit: 0 = ok; 1 = usage / precondition error.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';

const MODES = ['confirm', 'auto', 'skip'];
const PRIOR_COMMENTS = ['read', 'ignore'];

function fail(code, message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(code);
}

// Minimal JSONC tolerance: strip // line and /* */ block comments not inside strings.
function stripJsonComments(text) {
  let out = '';
  let inStr = false;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n ?? ''; i++; continue; }
      if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === '\'') { inStr = true; quote = c; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return out;
}

let parsed;
try {
  parsed = parseCli(process.argv.slice(2), {
    options: { 'repo-path': { type: 'string' }, 'post-mode': { type: 'string' }, 'prior-comments': { type: 'string' } },
    positionals: [0, 1],
  });
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  fail(1, error.message);
}
const arg = (flag, def) => parsed.values[flag.slice(2)] || def;
const command = parsed.positionals[0];
if (command !== 'resolve') fail(1, 'first arg must be "resolve"');

const repoPath = arg('--repo-path', '.');
function cliChoice(flag, choices) {
  const raw = arg(flag, '');
  const value = raw.trim().toLowerCase();
  if (value && !choices.includes(value)) fail(1, `${flag} must be one of ${choices.join(' | ')} (got "${raw}")`);
  return value;
}
const cliPost = cliChoice('--post-mode', MODES);
const cliPrior = cliChoice('--prior-comments', PRIOR_COMMENTS);

// Machine-local prefs live in a SELF-IGNORED folder: {repo}/.github/pr-review.local/ holds
// config.json plus a ".gitignore" of "*", so the folder ignores its own contents (including that
// .gitignore). This never touches the reviewed repo's root .gitignore -- mirrors the
// pr-review-worktree "pr-review/.gitignore = *" self-ignore precedent.
const localDir = resolve(process.cwd(), repoPath, '.github', 'pr-review.local');
const localPath = join(localDir, 'config.json');
const relLocalDir = join(repoPath, '.github', 'pr-review.local').replace(/\\/g, '/');
const relLocalPath = join(repoPath, '.github', 'pr-review.local', 'config.json').replace(/\\/g, '/');

const notices = [];
let file = null;
let unreadable = false;
if (existsSync(localPath)) {
  try {
    file = JSON.parse(stripJsonComments(readFileSync(localPath, 'utf8')));
  } catch {
    unreadable = true;
  }
  // A file holding JSON null must not count as "no file": that would scaffold over it.
  if (typeof file !== 'object' || file === null) {
    file = null;
    unreadable = true;
  }
}
// '' for an absent key; a value that is not a string can never be valid, so it maps to one that is not.
const fromFile = (key) => {
  const value = file?.[key];
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value.trim().toLowerCase() : `(${typeof value})`;
};

let postMode = 'confirm';
let source = 'default';
let firstRun = false;
let scaffolded = false;
// Said even when flags decide both keys: the file is still broken.
if (unreadable) {
  notices.push(`Could not parse ${relLocalPath}; using post-mode "confirm" and prior-comments "read" unless a flag says otherwise. Fix the JSON or delete the file to re-scaffold.`);
}
if (cliPost) {
  // CLI flag wins and writes nothing (zero-config CI / unattended path).
  postMode = cliPost;
  source = 'cli';
} else if (unreadable) {
  // Reported above.
} else if (file) {
  if (MODES.includes(fromFile('post-mode'))) {
    postMode = fromFile('post-mode');
    source = 'local-file';
  } else {
    notices.push(`${relLocalPath} has no valid "post-mode" (expected ${MODES.join(' | ')}); defaulting to "confirm".`);
  }
} else if (!cliPrior) {
  // Any CLI flag marks an unattended call, which writes nothing.
  // First interactive run: scaffold config.json (default confirm) + gitignore it.
  const scaffold = {
    _help: 'Machine-local pr-review preferences -- NOT committed (gitignored). ' +
      '"post-mode" controls Step 9.2 PR-comment posting: ' +
      '"confirm" = ask before posting (default, safe); ' +
      '"auto" = post unattended with no prompt (hands-off; posts to the real PR); ' +
      '"skip" = never post, keep local artifacts only (dry-run). ' +
      'Override per call with /pr-review ... --auto | --confirm | --skip-post. ' +
      '"prior-comments" controls Step 2: "read" = read existing PR comments to avoid duplicates (default); ' +
      '"ignore" = clean mode, review the diff alone. Override per call with --clean | --with-comments.',
    'post-mode': 'confirm',
    'prior-comments': 'read',
  };
  try {
    mkdirSync(localDir, { recursive: true });
    writeFileSync(localPath, JSON.stringify(scaffold, null, 2) + '\n', 'utf8');
    // Self-ignore the whole folder (including this .gitignore itself) -- never touches root .gitignore.
    writeFileSync(join(localDir, '.gitignore'), '*\n', 'utf8');
    firstRun = true;
    scaffolded = true;
    notices.push(
      `First pr-review run: created ${relLocalPath} (self-ignored via ${relLocalDir}/.gitignore, never committed) with post-mode "confirm".\n` +
      'Posting policy (Step 9.2):\n' +
      '  - confirm (current): asks before posting the review comment.\n' +
      '  - auto:    posts the comment unattended -- WARNING: hands-off, posts to the real PR with no prompt.\n' +
      '  - skip:    never posts; keeps the local pr-comment.md only (dry-run).\n' +
      `Change it by editing "post-mode" in ${relLocalPath}, or override per call with --auto / --confirm / --skip-post.\n` +
      `Set "prior-comments" to "ignore" (or pass --clean) to review the diff without reading existing PR comments.`);
  } catch (e) {
    // Non-fatal: fall back to the safe default without a persisted file.
    notices.push(`Could not scaffold ${relLocalDir} (${(e && e.message) || e}); using "confirm" for this run.`);
  }
}

// Unlike post-mode, a config file written before this key existed simply lacks it: default quietly.
let priorComments = 'read';
let priorCommentsSource = 'default';
if (cliPrior) {
  priorComments = cliPrior;
  priorCommentsSource = 'cli';
} else if (PRIOR_COMMENTS.includes(fromFile('prior-comments'))) {
  priorComments = fromFile('prior-comments');
  priorCommentsSource = 'local-file';
} else if (fromFile('prior-comments')) {
  notices.push(`${relLocalPath} has no valid "prior-comments" (expected ${PRIOR_COMMENTS.join(' | ')}); defaulting to "read".`);
}

const result = { postMode, source, priorComments, priorCommentsSource, firstRun, scaffolded, localPath: relLocalPath };
if (notices.length > 0) result.notice = notices.join('\n');
console.log(JSON.stringify(result));

