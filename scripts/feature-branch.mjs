#!/usr/bin/env node
// feature-branch.mjs -- put a repository on the feature branch of a change, made from the freshly
// fetched target branch, before the change's first edit. Every skill that opens a pull request
// runs it: /work, /tool-dev update and /dep-audit.
//
// It stops, in this order, when:
//   - a local branch named --branch exists, unless --resume says this run resumes the change that
//     made it;
//   - the working tree has uncommitted changes, tracked or untracked: a switch carries them onto
//     the branch, and the change's commit would take them along. A --resume while HEAD is already
//     on --branch does not stop: nothing is switched, and the changes are taken to be the
//     resumed change's own work, which `resumed` lists;
//   - fetching --target from origin fails.
// Otherwise it fetches origin's --target into refs/remotes/origin/<target> (an explicit refspec,
// so a single-branch clone gets the ref too) and creates --branch from it with
// `git switch --no-track -c`. The branch has no upstream, so a bare push cannot reach the target:
// push it with `git push -u origin <branch>`. With --resume and an existing branch, it switches to
// that branch, or stays on it, without fetching: the branch keeps its commits and its base.
//
// Usage: node feature-branch.mjs --target <branch> --branch <feature-branch> [--repo-path <p>] [--resume]
//
// stdout = one JSON object with a status:
//   created       { status, branch, target, base, head }                 exit 0
//   resumed       { status, branch, head, switched, changes }            exit 0
//   dirty         { status, branch, current, changes, message }          exit 3
//   exists        { status, branch, current, head, message }             exit 4
//   fetch-failed  { status, target, message }                            exit 5
// changes holds `git status --porcelain` lines (paths from the repository root); current is the
// branch HEAD is on, or null when detached.
// Exit codes: 0 ok | 1 git failure (not a work tree, the switch failed) | 2 usage error
//   | 3 uncommitted changes | 4 the branch exists | 5 the fetch failed.

import { execFileSync } from 'node:child_process';
import { parseCli, UsageError } from './cli-args.mjs';

class Stop {
  constructor(code, result) {
    this.code = code;
    this.result = result;
  }
}

function git(repoPath, args) {
  return execFileSync('git', ['-C', repoPath, '--no-pager', ...args], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function tryGit(repoPath, args) {
  try {
    return git(repoPath, args).trim();
  } catch {
    return null;
  }
}

function checkBranchName(name, option) {
  if (!name) throw new UsageError(`${option} <branch> is required`);
  // check-ref-format takes a leading dash for an option, and git refuses such a branch anyway.
  let valid = !name.startsWith('-');
  try {
    if (valid) git('.', ['check-ref-format', `refs/heads/${name}`]);
  } catch (error) {
    // Exit 1 is git's verdict on the name; anything else (git missing) is a git failure.
    if (error.status !== 1) throw error;
    valid = false;
  }
  if (!valid) throw new UsageError(`${option} is not a valid branch name: ${name}`);
}

function main(argv) {
  const { values } = parseCli(argv, {
    options: {
      'repo-path': { type: 'string', default: '.' },
      target: { type: 'string' },
      branch: { type: 'string' },
      resume: { type: 'boolean', default: false },
    },
  });
  const { 'repo-path': repoPath, target, branch, resume } = values;
  checkBranchName(target, '--target');
  checkBranchName(branch, '--branch');
  if (branch === target) throw new UsageError('--branch must differ from --target');
  if (git(repoPath, ['rev-parse', '--is-inside-work-tree']).trim() !== 'true') throw new Error(`${repoPath} is not a git work tree`);

  const current = tryGit(repoPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const changes = git(repoPath, ['status', '--porcelain', '--untracked-files=normal']).split(/\r?\n/).filter(Boolean);
  const existing = tryGit(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (existing && !resume) {
    throw new Stop(4, {
      status: 'exists', branch, current, head: existing,
      message: `A branch named ${branch} exists. Pass --resume if this run resumes the change that made it; otherwise pick another name.`,
    });
  }
  if (existing && current === branch) return { status: 'resumed', branch, head: existing, switched: false, changes };
  if (changes.length) {
    throw new Stop(3, {
      status: 'dirty', branch, current, changes,
      message: 'The working tree has uncommitted changes; a switch would carry them onto the branch. Commit, stash or remove them first.',
    });
  }
  if (existing) {
    git(repoPath, ['switch', '--quiet', branch]);
    return { status: 'resumed', branch, head: existing, switched: true, changes };
  }

  const remoteRef = `refs/remotes/origin/${target}`;
  try {
    git(repoPath, ['fetch', '--quiet', 'origin', `+refs/heads/${target}:${remoteRef}`]);
  } catch (error) {
    throw new Stop(5, { status: 'fetch-failed', target, message: (error.stderr || error.message).toString().trim() });
  }
  git(repoPath, ['switch', '--quiet', '--no-track', '-c', branch, remoteRef]);
  return { status: 'created', branch, target, base: git(repoPath, ['rev-parse', remoteRef]).trim(), head: git(repoPath, ['rev-parse', 'HEAD']).trim() };
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2))));
} catch (error) {
  if (error instanceof Stop) {
    console.log(JSON.stringify(error.result));
    process.exitCode = error.code;
  } else {
    const usage = error instanceof UsageError;
    console.error(`feature-branch: ${usage ? error.message : (error.stderr?.toString().trim() || error.message)}`);
    process.exitCode = usage ? 2 : 1;
  }
}
