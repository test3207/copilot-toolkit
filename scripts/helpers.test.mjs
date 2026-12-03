import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCli, UsageError } from './cli-args.mjs';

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
    [['create-work-item', ...scope, '--type', 'Bug', '--title', '--body-file', 'b.html'], /'--title' argument is ambiguous/],
    [['link-pr', ...scope, '--id', '7'], /link-pr needs --pr-id/],
    [['get-work-item', ...scope, '--id', 'abc'], /--id must be a number/],
  ]) {
    const result = run('ado-rest.mjs', args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /az login|token/);
  }
});

test('helper scripts reject unknown options, missing values and stray arguments with their usage exit code', () => {
  for (const [name, args, status, pattern] of [
    ['add-submodule.mjs', ['--name', 'x', '--clone-url', 'u', '--branch', 'main', '--bogus'], 1, /Unknown option '--bogus'/],
    ['add-submodule.mjs', ['--name', '--clone-url', 'u', '--branch', 'main'], 1, /ambiguous/],
    ['pr-review-assemble.mjs', ['init', '--repo', 'r', '--pr-id', '1', 'extra'], 1, /unexpected argument \\"extra\\"/],
    ['pr-review-config.mjs', ['resolve', '--post-mode'], 1, /argument missing/],
    ['pr-review-worktree.mjs', ['cleanup', '--repo', 'r', '--pr-id', '1', '--repo', 's'], 1, /--repo was given more than once/],
    ['github-rest.mjs', ['get-pr', '--owner', 'o', '--repo', 'r', '--pr-id', 'x'], 2, /--pr-id must be a number/],
    ['github-rest.mjs', ['get-pr', '--owner', 'o', '--repo', 'r', '--prid', '1'], 2, /Unknown option '--prid'/],
    ['lint-public.mjs', ['--path', 'a', 'b'], 2, /Unexpected argument 'b'/],
    ['lint-public.mjs', ['--path', 'scripts', '--path', ''], 2, /--path was given no usable values/],
    ['lint-recipes.mjs', ['--strict', '.github'], 2, /Unknown option '--strict'/],
    ['run-safe.mjs', ['--command', 'git status', '--timeout', '5'], 2, /Unknown option '--timeout'/],
    ['toolkit-check.mjs', ['--consumer-root', ''], 2, /--consumer-root requires a value/],
    ['parse-input.mjs', ['https://example.invalid/a', 'b'], 1, /unexpected argument \\"b\\"/],
    ['parse-git-remote.mjs', ['--x'], 1, /Unknown option '--x'/],
    ['derive-repo-context.mjs', ['https://github.com/o/r', '1', '2'], 1, /unexpected argument \\"2\\"/],
    ['ado-rest.mjs', ['get-pr', '--org', '--project', 'p', '--repo-guid', 'g', '--pr-id', '1'], 2, /ambiguous/],
    ['preflight.mjs', ['--platform', 'gitlab'], 1, /--platform must be ado or github/],
    ['work-snapshot.mjs', ['take', '--out', 'a.json', '--out', 'b.json'], 2, /--out was given more than once/],
  ]) {
    const result = run(name, args);
    assert.equal(result.status, status, `${name} ${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, pattern, `${name} ${args.join(' ')}`);
  }
});

test('parseCli collects repeatable options, accepts --opt=value and treats -- as the end of options', () => {
  const options = { tag: { type: 'string', multiple: true }, mode: { type: 'string' }, dry: { type: 'boolean' } };
  const { values, positionals } = parseCli(['--tag', 'a', '--tag=b', '--mode=-x', '--', '--dry'], { options, positionals: [0, 1] });
  assert.deepEqual(values.tag, ['a', 'b']);
  assert.equal(values.mode, '-x');
  assert.equal(values.dry, undefined);
  assert.deepEqual(positionals, ['--dry']);
});

test('parseCli turns every argument mistake into a one-line UsageError and leaves spec bugs alone', () => {
  const options = { mode: { type: 'string' }, dry: { type: 'boolean' } };
  for (const [argv, positionals, pattern] of [
    [['--nope'], [0, 0], /Unknown option '--nope'/],
    [['--mode'], [0, 0], /--mode/],
    [['--mode', '--dry'], [0, 0], /--mode=-XYZ/],
    [['--mode', 'a', '--mode', 'b'], [0, 0], /--mode was given more than once/],
    [['--dry', '--dry'], [0, 0], /--dry was given more than once/],
    [['stray'], [0, 0], /Unexpected argument 'stray'|unexpected argument "stray"/],
    [['one', 'two'], [0, 1], /unexpected argument "two"/],
    [[], [1, 1], /expected at least 1 argument/],
  ]) {
    assert.throws(() => parseCli(argv, { options, positionals }), (error) => {
      assert.ok(error instanceof UsageError, `${argv.join(' ')}: ${error}`);
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /\n/);
      return true;
    });
  }
  assert.throws(() => parseCli([], { options: { mode: { type: 'number' } } }), (error) => !(error instanceof UsageError));
});

test('parse-input reads its input from the parser, so -- ends the options', () => {
  const result = run('parse-input.mjs', ['--', '42']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { type: 'unknown', id: '42' });
});

// Read from the script, so the boundary cases keep landing on boundaries if the sizes change.
function lintPublicConstant(name) {
  const source = fs.readFileSync(script('lint-public.mjs'), 'utf8');
  const literal = source.match(new RegExp(`const ${name} = ([\\d *]+);`));
  assert.ok(literal, `${name} not found in lint-public.mjs`);
  return literal[1].split('*').reduce((product, factor) => product * Number(factor), 1);
}

test('lint-public streams every encoding it detects, across read boundaries, and counts lines like File.ReadLines', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-public-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Built at run time, so this file does not trip the gate it tests.
  const marker = ['ms', 'azure'].join('');
  const utf16be = (text) => Buffer.from(text, 'utf16le').swap16();
  const utf32 = (text, littleEndian) => Buffer.concat([...text].map((character) => {
    const unit = Buffer.alloc(4);
    if (littleEndian) unit.writeUInt32LE(character.codePointAt(0));
    else unit.writeUInt32BE(character.codePointAt(0));
    return unit;
  }));
  const body = `first\r\nsecond ${marker}\n`;
  const chunk = lintPublicConstant('CHUNK_BYTES');
  // UTF-8: a CRLF split across the first read boundary, a three-byte character across the second
  // and the marker across the third.
  let utf8 = `${'x'.repeat(chunk - 1)}\r\n`;
  utf8 += `${'y'.repeat(2 * chunk - 1 - Buffer.byteLength(utf8))}\u4e2d${marker}\n`;
  utf8 += `${'z'.repeat(3 * chunk - 3 - Buffer.byteLength(utf8))}${marker}\n`;
  // UTF-16 BE after its 2-byte BOM: a surrogate pair split across the first read boundary, the
  // marker across the second.
  const astral = String.fromCodePoint(0x20000);
  let utf16 = `${'x'.repeat(chunk / 2 - 2)}${astral}`;
  utf16 += `${'y'.repeat(chunk - 1 - 3 - utf16.length)}${marker}\n${marker}`;
  // UTF-32 LE after its 4-byte BOM: the marker split across the first read boundary.
  const utf32Text = `${'x'.repeat(chunk / 4 - 1 - 3)}${marker}\n${marker}`;
  const files = {
    'utf8-bom.md': [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)]), [2]],
    'utf16le-bom.md': [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]), [2]],
    'utf16be-bom.md': [Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(body)]), [2]],
    'utf32le-bom.md': [Buffer.concat([Buffer.from([0xff, 0xfe, 0, 0]), utf32(body, true)]), [2]],
    'utf32be-bom.md': [Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), utf32(body, false)]), [2]],
    'utf16le-no-bom.md': [Buffer.from(body, 'utf16le'), [2]],
    'utf16be-no-bom.md': [utf16be(body), [2]],
    'lone-cr-no-final-newline.md': [Buffer.from(`a\rb\r${marker}`), [3]],
    'large-utf8.md': [Buffer.from(utf8), [2, 3]],
    'large-utf16be.md': [Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(utf16)]), [1, 2]],
    'large-utf32le.md': [Buffer.concat([Buffer.from([0xff, 0xfe, 0, 0]), utf32(utf32Text, true)]), [1, 2]],
    // A lone CR as the last byte of a read, followed by something other than LF.
    'cr-at-boundary.md': [Buffer.from(`${'a'.repeat(chunk - 1)}\rb${marker}`), [2]],
    // A CR as the last byte of a file that ends exactly on a read boundary.
    'cr-at-end-of-full-read.md': [Buffer.from(`${marker}${'c'.repeat(chunk - marker.length - 1)}\r`), [1]],
  };
  for (const [name, [bytes]] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), bytes);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'nested.md'), marker);

  const result = run('lint-public.mjs', ['--path', dir]);
  assert.equal(result.status, 1, result.stderr);
  const lines = result.stdout.trim().split(/\r?\n/);
  // Files before subdirectories; readdir order within a directory differs between platforms.
  assert.equal(lines.at(-1), `${path.join(dir, 'sub', 'nested.md')}:1: ${marker}`);
  const expected = Object.entries(files).flatMap(([name, [, hits]]) => hits.map((line) => `${path.join(dir, name)}:${line}: ${marker}`));
  assert.deepEqual(lines.slice(0, -1).sort(), expected.sort());
});

test('lint-public matches a file without line breaks in windows, once per marker', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-public-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = ['ms', 'azure'].join('');
  const file = path.join(dir, 'minified.json');
  const fd = fs.openSync(file, 'w');
  // Dense markers for longer than several windows, so some of them straddle a window's end. (A file
  // past V8's string limit, about 512 MiB, is what crashed the unwindowed gate; too big to write here.)
  const markers = Math.ceil((3 * lintPublicConstant('WINDOW_CHARS')) / 1003);
  fs.writeSync(fd, `${'x'.repeat(996)}${marker}`.repeat(markers));
  fs.writeSync(fd, `${'y'.repeat(100000)}${marker}`);
  fs.closeSync(fd);

  const result = spawnSync(process.execPath, [script('lint-public.mjs'), '--path', file], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  const lines = result.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, markers + 1);
  assert.ok(lines.every((line) => line === `${file}:1: ${marker}`), lines.find((line) => line !== `${file}:1: ${marker}`));
});

test('run-safe relays captured output unchanged and starts the stderr heading on a fresh line', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-run-safe-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const large = 'o'.repeat(3 * 1024 * 1024);
  for (const [name, stdout, stderr, expected] of [
    ['large stdout without a final newline', large, 'warn', `${large}\n--- stderr ---\nwarn`],
    ['stdout ending in a newline', 'out\n', 'warn', 'out\n--- stderr ---\nwarn'],
    ['empty stdout', '', 'warn', '--- stderr ---\nwarn'],
    ['no stderr', 'only\n', '', 'only\n'],
  ]) {
    const child = path.join(dir, `${name.replace(/\W+/g, '-')}.mjs`);
    fs.writeFileSync(child, `process.stdout.write(${JSON.stringify(stdout)});\nprocess.stderr.write(${JSON.stringify(stderr)});\nprocess.exitCode = 1;\n`);
    const result = spawnSync(process.execPath, [script('run-safe.mjs'), '--command', `node "${child}"`, '--timeout-sec', '120'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 150000, windowsHide: true, maxBuffer: 4 * large.length,
    });
    assert.ifError(result.error);
    // pwsh -Command reports any failing native command as 1, so 1 is the code both shells relay.
    assert.equal(result.status, 1, `${name}: ${result.stderr}`);
    assert.equal(result.stdout.length, expected.length, name);
    assert.ok(result.stdout === expected, `${name}: relayed output differs`);
  }
});
