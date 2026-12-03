import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));

function run(name, args, cwd) {
  const result = spawnSync(process.execPath, [script(name), ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

function fixtureGit(cwd, ...args) {
  const result = spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', ['--no-pager', '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
  { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('derive-repo-context accepts a review input naming the same repository in any spelling', () => {
  for (const [remote, input] of [
    ['https://github.com/Owner/Repo.git', 'https://github.com/owner/repo/pull/7?tab=files'],
    ['git@github.com:owner/repo.git', 'https://github.com/OWNER/Repo/pull/7'],
    ['https://org@dev.azure.com/org/My%20Project/_git/repo', 'https://org.visualstudio.com/DefaultCollection/My Project/_git/Repo/pullrequest/5'],
    ['https://github.com/owner/repo', 'https://github.com/owner/repo/pull/7#discussion_r1'],
    ['ssh://git@github.com/owner/repo.git', 'https://github.com/owner/repo/pull/7'],
    ['ssh://git@ssh.dev.azure.com:22/v3/org/proj/repo', 'https://dev.azure.com/org/proj/_git/repo/pullrequest/5'],
    ['git@ssh.dev.azure.com:v3/my-org/proj/repo', 'https://my-org.visualstudio.com/proj/_git/repo/pullrequest/5'],
    ['https://user@org.visualstudio.com/proj/_git/repo', 'https://dev.azure.com/org/proj/_git/repo/pullrequest/5'],
    ['https://github.com/owner/repo', '42'],
    ['https://github.com/owner/repo', ''],
    ['https://github.com/owner/repo', 'https://github.com/other/repo/issues/3'],
    // An unrecognized remote is resolved from .github/pr-review.json, not compared here.
    ['https://example.com/team/repo.git', 'https://github.com/team/other/pull/1'],
    ['https://example.com/team/repo.git', '42'],
  ]) {
    const result = run('derive-repo-context.mjs', [remote, input]);
    assert.equal(result.status, 0, `${remote} ${input}: ${result.stdout}`);
    assert.equal(JSON.parse(result.stdout).mismatch, undefined);
  }
  const legacy = run('derive-repo-context.mjs', ['https://github.com/owner/repo']);
  assert.equal(legacy.status, 0);
  assert.deepEqual(JSON.parse(legacy.stdout), { platform: 'github', owner: 'owner', repoName: 'repo' });
});

test('derive-repo-context stops on a review input naming another repository', () => {
  for (const [remote, input, inputRepo] of [
    ['https://github.com/owner/repo.git', 'https://github.com/owner/other/pull/7', { platform: 'github', owner: 'owner', repoName: 'other' }],
    ['https://dev.azure.com/org/proj/_git/repo', 'https://github.com/owner/repo/pull/7', { platform: 'github', owner: 'owner', repoName: 'repo' }],
    ['https://dev.azure.com/org/proj/_git/repo', 'https://dev.azure.com/other/proj/_git/repo/pullrequest/5', { platform: 'ado', org: 'other', project: 'proj', repoName: 'repo' }],
  ]) {
    const result = run('derive-repo-context.mjs', [remote, input]);
    assert.equal(result.status, 3, `${remote} ${input}`);
    const output = JSON.parse(result.stdout);
    assert.equal(output.mismatch, true);
    assert.deepEqual(output.inputRepo, inputRepo);
    assert.match(output.message, /registry entry/);
  }
});

test('derive-repo-context treats a PR URL in the remote slot as a missing remote', () => {
  // What Windows PowerShell 5.1 passes when "$(git remote get-url origin)" is empty.
  const result = run('derive-repo-context.mjs', ['https://github.com/owner/repo/pull/7']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No remote URL provided/);
});

test('derive-repo-context never echoes credentials from an unrecognized remote', () => {
  const result = run('derive-repo-context.mjs', ['https://user:s3cret-token@example.com/team/repo.git', 'https://github.com/team/repo/pull/1']);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /s3cret-token|user:/);
  assert.equal(JSON.parse(result.stdout).remote, 'https://example.com/team/repo');
});

test('work-snapshot attributes only post-handoff changes, includes new files and leaves the index alone', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'work snapshot '));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const repo = path.join(workspace, 'repos', 'one');
  fs.mkdirSync(repo, { recursive: true });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  fixtureGit(repo, 'init', '--quiet');
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  write('a.txt', 'a\n');
  write('b.txt', 'b\n');
  write('c.txt', `${lines}\n`);
  write('staged.txt', 's\n');
  write('flagged.txt', 'f\n');
  fixtureGit(repo, 'add', '--all');
  fixtureGit(repo, 'commit', '--quiet', '-m', 'base');
  // Work that was already in the tree before the handoff, including a staged edit.
  write('a.txt', 'a, edited before the handoff\n');
  write('untracked-before.txt', 'u\n');
  write('staged.txt', 's, staged before the handoff\n');
  fixtureGit(repo, 'add', 'staged.txt');
  // An assume-unchanged file is still the implementer's change when it edits it.
  fixtureGit(repo, 'update-index', '--assume-unchanged', 'flagged.txt');
  write('metrics/work/7/spec.md', 'spec\n');
  const statusBefore = fixtureGit(repo, 'status', '--porcelain');

  // From the workspace root, as /work runs it in a submodule mount; bookkeeping inside the repo.
  const taken = run('work-snapshot.mjs', ['take', '--repo-path', 'repos/one', '--out', 'repos/one/tmp/work/7/snapshot-base.json'], workspace);
  assert.equal(taken.status, 0, taken.stderr);
  assert.match(JSON.parse(taken.stdout).tree, /^[0-9a-f]{40}$/);
  assert.equal(fixtureGit(repo, 'status', '--porcelain').replace(/^\?\? tmp\/\n/m, ''), statusBefore);

  // The implementer's changes, plus the caller's own bookkeeping.
  write('a.txt', 'a, edited again by the implementer\n');
  write('b.txt', 'b, changed\n');
  write('new.txt', 'n\n');
  write('flagged.txt', 'f, edited by the implementer\n');
  fs.renameSync(path.join(repo, 'c.txt'), path.join(repo, 'd.txt'));
  write('metrics/work/7/spec.md', 'spec\nauto-bounce round 1: note\n');
  write('tmp/work/7/51-detail.md', 'section\n');

  const expected = [
    { status: 'M', path: 'a.txt' },
    { status: 'M', path: 'b.txt' },
    { status: 'R', from: 'c.txt', path: 'd.txt' },
    { status: 'M', path: 'flagged.txt' },
    { status: 'A', path: 'new.txt' },
  ];
  const byPath = (x, y) => x.path.localeCompare(y.path);
  const diffed = run('work-snapshot.mjs', ['diff', '--repo-path', 'repos/one', '--base', 'repos/one/tmp/work/7/snapshot-base.json',
    '--out-dir', 'repos/one/tmp/work/7', '--exclude', 'repos/one/metrics/work/7'], workspace);
  assert.equal(diffed.status, 0, diffed.stderr);
  const report = JSON.parse(diffed.stdout);
  const prefixed = (entry) => ({ ...entry, path: `repos/one/${entry.path}`, ...(entry.from ? { from: `repos/one/${entry.from}` } : {}) });
  assert.deepEqual(report.changed.sort(byPath), expected.map(prefixed));
  assert.equal(report.diffFile, 'repos/one/tmp/work/7/diff.txt');
  const patch = fs.readFileSync(path.join(repo, 'tmp/work/7/diff.txt'), 'utf8');
  assert.match(patch, /^\+\+\+ b\/repos\/one\/b\.txt$/m);
  assert.match(patch, /edited again by the implementer/);
  assert.doesNotMatch(patch, /untracked-before|auto-bounce|staged before/);
  assert.equal(fixtureGit(repo, 'diff', '--cached', '--name-only'), 'staged.txt\n');
  assert.match(fixtureGit(repo, 'ls-files', '-v', 'flagged.txt'), /^h /);

  // From inside the repository the same change reads with repository-relative paths.
  const inside = run('work-snapshot.mjs', ['diff', '--base', 'tmp/work/7/snapshot-base.json',
    '--out-dir', 'tmp/work/7', '--exclude', 'metrics/work/7'], repo);
  assert.equal(inside.status, 0, inside.stderr);
  assert.deepEqual(JSON.parse(inside.stdout).changed.sort(byPath), expected);
});

test('work-snapshot lists the latest round separately and handles deletions and subdirectory repo paths', (context) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'work-snapshot-rounds-'));
  context.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  fixtureGit(repo, 'init', '--quiet');
  write('x.txt', 'x\n');
  write('y.txt', 'y\n');
  write('sub/s.txt', 's\n');
  fixtureGit(repo, 'add', '--all');
  fixtureGit(repo, 'commit', '--quiet', '-m', 'base');
  const take = (out, ...args) => assert.equal(run('work-snapshot.mjs', ['take', '--out', out, ...args], repo).status, 0);
  const byPath = (x, y) => x.path.localeCompare(y.path);

  take('tmp/work/1/snapshot-base.json');
  take('tmp/work/1/snapshot-round.json');
  write('x.txt', 'x, round 1\n');
  fs.rmSync(path.join(repo, 'y.txt'));
  take('tmp/work/1/snapshot-round.json');
  write('z.txt', 'z, round 2\n');
  const rounds = run('work-snapshot.mjs', ['diff', '--base', 'tmp/work/1/snapshot-base.json',
    '--round-base', 'tmp/work/1/snapshot-round.json', '--out-dir', 'tmp/work/1'], repo);
  assert.equal(rounds.status, 0, rounds.stderr);
  const report = JSON.parse(rounds.stdout);
  assert.deepEqual(report.changed.sort(byPath), [
    { status: 'M', path: 'x.txt' }, { status: 'D', path: 'y.txt' }, { status: 'A', path: 'z.txt' },
  ]);
  assert.deepEqual(report.roundChanged, [{ status: 'A', path: 'z.txt' }]);

  // A repo path below the repository root reports each path once, from the current directory.
  take('tmp/sub/snapshot-base.json', '--repo-path', 'sub');
  write('sub/s.txt', 's, changed\n');
  const sub = run('work-snapshot.mjs', ['diff', '--repo-path', 'sub', '--base', 'tmp/sub/snapshot-base.json', '--out-dir', 'tmp/sub'], repo);
  assert.equal(sub.status, 0, sub.stderr);
  assert.deepEqual(JSON.parse(sub.stdout).changed, [{ status: 'M', path: 'sub/s.txt' }]);
  assert.match(fs.readFileSync(path.join(repo, 'tmp/sub/diff.txt'), 'utf8'), /^\+\+\+ b\/sub\/s\.txt$/m);

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'work-snapshot-not-a-repo-'));
  context.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const failed = run('work-snapshot.mjs', ['take', '--out', 'x.json'], outside);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /^work-snapshot: /);
});

test('work-snapshot rejects bad usage with exit 2', (context) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'work-snapshot-usage-'));
  context.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fixtureGit(repo, 'init', '--quiet');
  for (const args of [[], ['take'], ['take', '--out'], ['take', '--out', 'x.json', '--bogus'], ['diff', '--base', 'missing.json', '--out-dir', 'o'], ['take', '--out', 'x.json', 'extra']]) {
    const result = run('work-snapshot.mjs', args, repo);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /^work-snapshot: /);
  }
});

test('ado-rest rejects bad usage with exit 2 before asking az for a token', () => {
  const scope = ['--org', 'o', '--project', 'p'];
  for (const [args, message] of [
    [[], /ops: get-repo \| .* \| link-pr/],
    [['frob', ...scope], /unknown op "frob"/],
    [['get-pr', '--repo-guid', 'g', '--pr-id', '1'], /needs --org and --project/],
    [['create-pr', ...scope, '--repo-guid', 'g', '--source', 'a'], /create-pr needs --target --title --body-file/],
    [['create-work-item', ...scope, '--type', 'Bug', '--title', '--body-file', 'b.html'], /create-work-item needs --title/],
    [['link-pr', ...scope, '--id', '7'], /link-pr needs --pr-id/],
    [['get-work-item', ...scope, '--id', 'abc'], /--id must be a number/],
  ]) {
    const result = run('ado-rest.mjs', args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /az login|token/);
  }
});
