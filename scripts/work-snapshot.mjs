#!/usr/bin/env node
// work-snapshot.mjs -- record what a work implementer actually changed, independently of its
// own summary, for the closure validators (skills/work/closure-validation.md).
//
// `take` records the whole working tree of {repo-path} -- tracked edits and untracked,
// non-ignored files -- as a git tree object, before the implementer is dispatched. `diff` records
// it again and compares the two, so changes that were already in the working tree before the
// handoff are not attributed to the implementer, and new files are included.
//
// The tree is built in a temporary copy of the index. The real index, the working tree, HEAD and
// refs are never modified; the only side effect is blob and tree objects in the object store,
// which git gc prunes once unreferenced.
//
// Usage:
//   take: node work-snapshot.mjs take --repo-path <p> --out <file>
//   diff: node work-snapshot.mjs diff --repo-path <p> --base <file> --out-dir <dir>
//                                     [--round-base <file>] [--exclude <path>]...
//
// Paths are relative to the current directory. `diff` leaves out --out-dir, the snapshot files
// and every --exclude path, so the caller's own bookkeeping (spec notes, validator section
// files) never shows up as an implementer change. With --round-base (the snapshot taken before
// the latest dispatch) it also lists what changed in that round alone.
//
// stdout (take) = { tree, head, takenAt }, also written to --out.
// stdout (diff) = { base, current, diffFile, changed: [{ status, path, from? }], roundChanged? };
//   the full patch since --base is written to {out-dir}/diff.txt. status is git's letter: A, M, D,
//   R (from = old path), T. Paths, in `changed` and in the patch, are relative to the current
//   directory like the arguments.
// Exit codes: 0 ok | 1 git failure | 2 usage error.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

class UsageError extends Error {}

function git(repoPath, args, env = {}, input = undefined) {
  return execFileSync('git', ['-C', repoPath, '-c', 'core.safecrlf=false', '--no-pager', ...args], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true, input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });
}

function snapshotTree(repoPath) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'work-snapshot-'));
  try {
    const index = path.join(directory, 'index');
    // Starting from a copy of the real index keeps its stat cache, so unchanged files are not rehashed.
    const realIndex = path.resolve(repoPath, git(repoPath, ['rev-parse', '--git-path', 'index']).trim());
    if (existsSync(realIndex)) copyFileSync(realIndex, index);
    const env = { GIT_INDEX_FILE: index };
    // `git add` skips files marked assume-unchanged, so the copy must not carry that bit. (Skip-worktree
    // stays: in a sparse checkout those files are absent on purpose, not deleted.)
    const assumed = git(repoPath, ['ls-files', '-v', '-z'], env).split('\0')
      .filter((entry) => /^[a-z] /.test(entry)).map((entry) => entry.slice(2));
    if (assumed.length) git(repoPath, ['update-index', '--no-assume-unchanged', '-z', '--stdin'], env, `${assumed.join('\0')}\0`);
    git(repoPath, ['add', '--all', '--', '.'], env);
    return git(repoPath, ['write-tree'], env).trim();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function head(repoPath) {
  try {
    return git(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD']).trim() || null;
  } catch {
    return null;
  }
}

// Paths outside the repository need no exclusion; the snapshot cannot contain them.
function excludeSpecs(repoPath, paths) {
  const root = path.resolve(repoPath);
  return paths.map((p) => path.relative(root, path.resolve(p)))
    .filter((relative) => relative && !relative.startsWith('..') && !path.isAbsolute(relative))
    .map((relative) => `:(exclude)${relative.split(path.sep).join('/')}`);
}

function parseChanged(output) {
  const tokens = output.split('\0');
  if (tokens.at(-1) === '') tokens.pop();
  const changed = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (status.startsWith('R') || status.startsWith('C')) {
      changed.push({ status: status[0], from: tokens[i], path: tokens[i + 1] });
      i += 2;
    } else {
      changed.push({ status: status[0], path: tokens[i++] });
    }
  }
  return changed;
}

function take(values) {
  if (!values.out) throw new UsageError('take needs --out <file>');
  const snapshot = { tree: snapshotTree(values['repo-path']), head: head(values['repo-path']), takenAt: new Date().toISOString() };
  mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}

function readTree(file) {
  let tree;
  try {
    tree = JSON.parse(readFileSync(file, 'utf8')).tree;
  } catch (error) {
    throw new UsageError(`cannot read the snapshot ${file}: ${error.message}`);
  }
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? '')) throw new UsageError(`${file} holds no tree id`);
  return tree;
}

function diff(values) {
  if (!values.base || !values['out-dir']) throw new UsageError('diff needs --base <file> and --out-dir <dir>');
  const base = readTree(values.base);
  const roundBase = values['round-base'] ? readTree(values['round-base']) : null;
  const repoPath = values['repo-path'];
  const current = snapshotTree(repoPath);
  const bookkeeping = [values['out-dir'], values.base, ...(values['round-base'] ? [values['round-base']] : []), ...(values.exclude ?? [])];
  const pathspec = ['--', '.', ...excludeSpecs(repoPath, bookkeeping)];
  // --relative keeps paths relative to --repo-path even when it is a subdirectory of its repository.
  const options = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--relative'];
  // Report paths as the caller (and the validators reading them) address files: from the current directory.
  const location = path.relative(process.cwd(), path.resolve(repoPath));
  const prefix = (location.startsWith('..') || path.isAbsolute(location) ? path.resolve(repoPath) : location)
    .split(path.sep).join('/').replace(/([^/])$/, '$1/');
  const changedSince = (from) => parseChanged(git(repoPath, ['diff', ...options, '--name-status', '-z', from, current, ...pathspec]))
    .map((entry) => ({ ...entry, path: prefix + entry.path, ...(entry.from ? { from: prefix + entry.from } : {}) }));
  mkdirSync(values['out-dir'], { recursive: true });
  const diffFile = path.join(values['out-dir'], 'diff.txt');
  writeFileSync(diffFile, git(repoPath, ['diff', ...options, `--src-prefix=a/${prefix}`, `--dst-prefix=b/${prefix}`, base, current, ...pathspec]));
  return {
    base, current, diffFile: diffFile.split(path.sep).join('/'), changed: changedSince(base),
    ...(roundBase ? { roundChanged: changedSince(roundBase) } : {}),
  };
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv, strict: true, allowPositionals: true,
    options: {
      'repo-path': { type: 'string', default: '.' },
      out: { type: 'string' },
      base: { type: 'string' },
      'out-dir': { type: 'string' },
      'round-base': { type: 'string' },
      exclude: { type: 'string', multiple: true },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length) throw new UsageError(`unexpected argument ${rest[0]}`);
  if (command === 'take') return take(values);
  if (command === 'diff') return diff(values);
  throw new UsageError('the command is take or diff');
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2))));
} catch (error) {
  const usage = error instanceof UsageError || error.code?.startsWith?.('ERR_PARSE_ARGS');
  console.error(`work-snapshot: ${usage ? error.message : (error.stderr?.toString().trim() || error.message)}`);
  process.exitCode = usage ? 2 : 1;
}
