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
  // The caller's bookkeeping: the self-ignored tmp/work/ (as SKILL.md has /work create it) and a note it keeps elsewhere.
  write('tmp/work/.gitignore', '*\n');
  write('tmp/work/7/spec.md', 'spec\n');
  write('notes/7.md', 'note\n');
  const statusBefore = fixtureGit(repo, 'status', '--porcelain');

  // From the workspace root, as /work runs it in a submodule mount; bookkeeping inside the repo.
  const taken = run('work-snapshot.mjs', ['take', '--repo-path', 'repos/one', '--out', 'repos/one/tmp/work/7/snapshot-base.json'], workspace);
  assert.equal(taken.status, 0, taken.stderr);
  assert.match(JSON.parse(taken.stdout).tree, /^[0-9a-f]{40}$/);
  assert.equal(fixtureGit(repo, 'status', '--porcelain'), statusBefore);

  // The implementer's changes, plus the caller's own bookkeeping.
  write('a.txt', 'a, edited again by the implementer\n');
  write('b.txt', 'b, changed\n');
  write('new.txt', 'n\n');
  write('flagged.txt', 'f, edited by the implementer\n');
  fs.renameSync(path.join(repo, 'c.txt'), path.join(repo, 'd.txt'));
  write('tmp/work/7/spec.md', 'spec\nauto-bounce round 1: note\n');
  write('notes/7.md', 'note, edited by the caller\n');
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
    '--out-dir', 'repos/one/tmp/work/7', '--exclude', 'repos/one/notes/7.md'], workspace);
  assert.equal(diffed.status, 0, diffed.stderr);
  const report = JSON.parse(diffed.stdout);
  const prefixed = (entry) => ({ ...entry, path: `repos/one/${entry.path}`, ...(entry.from ? { from: `repos/one/${entry.from}` } : {}) });
  assert.deepEqual(report.changed.sort(byPath), expected.map(prefixed));
  assert.equal(report.diffFile, 'repos/one/tmp/work/7/diff.txt');
  const patch = fs.readFileSync(path.join(repo, 'tmp/work/7/diff.txt'), 'utf8');
  assert.match(patch, /^\+\+\+ b\/repos\/one\/b\.txt$/m);
  assert.match(patch, /edited again by the implementer/);
  assert.doesNotMatch(patch, /untracked-before|auto-bounce|staged before|edited by the caller/);
  assert.equal(fixtureGit(repo, 'diff', '--cached', '--name-only'), 'staged.txt\n');
  assert.match(fixtureGit(repo, 'ls-files', '-v', 'flagged.txt'), /^h /);

  // From inside the repository the same change reads with repository-relative paths.
  const inside = run('work-snapshot.mjs', ['diff', '--base', 'tmp/work/7/snapshot-base.json',
    '--out-dir', 'tmp/work/7', '--exclude', 'notes/7.md'], repo);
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
    [['comment-work-item', ...scope, '--id', '7', '--body-file', 'b.md', '--format', 'rtf'], /--format must be html or markdown/],
    [['get-work-item', ...scope, '--id', '7', '--format', 'markdown'], /--format applies only to comment-work-item/],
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
    ['lint-links.mjs', ['--fix'], 2, /Unknown option '--fix'/],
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

test('lint-public reports emoji by code point and leaves typographic characters alone', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-public-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Built from code points, so this file does not trip the gate it tests.
  const [grinning, checkButton, star, selector, watch, check] = [0x1F600, 0x2705, 0x2B50, 0xFE0F, 0x231A, 0x2713].map((cp) => String.fromCodePoint(cp));
  const marker = ['ms', 'azure'].join('');
  const file = path.join(dir, 'doc.md');
  fs.writeFileSync(file, [
    'House style: an em dash \u2014, arrows \u2192 \u2194, a multiplication sign \u00d7, CJK \u4e2d and math \u2264.',
    `Emoji: ${grinning} then ${marker} then ${checkButton}${star}, an arrow made emoji \u2197${selector}, a watch ${watch} and a check ${check}.`,
  ].join('\n'));

  const result = run('lint-public.mjs', ['--path', file]);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    `${file}:2: emoji U+1F600`,
    `${file}:2: ${marker}`,
    `${file}:2: emoji U+2705`,
    `${file}:2: emoji U+2B50`,
    `${file}:2: emoji U+FE0F`,
    `${file}:2: emoji U+231A`,
    `${file}:2: emoji U+2713`,
  ]);

  // An emoji is exempted by the code point the gate prints, or by the character itself.
  const allowed = run('lint-public.mjs', ['--path', file, '--allow-value', `U+1F600,u+2705,${star},U+FE0F,U+231A,U+2713,${marker}`]);
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
});

test('lint-public reports an emoji once when the first window ends inside or right before it', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-public-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A line of ASCII grows by whole reads until it passes WINDOW_CHARS; the first window then ends
  // OVERLAP_CHARS before its length, which one 4-byte emoji (2 UTF-16 units) in it shortens by 2.
  const chunk = lintPublicConstant('CHUNK_BYTES');
  const reads = Math.floor(lintPublicConstant('WINDOW_CHARS') / chunk) + 1;
  const windowEnd = reads * chunk - 2 - lintPublicConstant('OVERLAP_CHARS');
  const grinning = String.fromCodePoint(0x1F600);
  // Starting one unit before the end splits the pair across the cut; starting at the end defers it.
  for (const start of [windowEnd - 1, windowEnd]) {
    const file = path.join(dir, `split-${start}.json`);
    fs.writeFileSync(file, `${'x'.repeat(start)}${grinning}${'y'.repeat(2 * chunk)}`);
    const result = run('lint-public.mjs', ['--path', file]);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [`${file}:1: emoji U+1F600`], `emoji at ${start}`);
  }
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
    fs.writeFileSync(child, `process.stdout.write(${JSON.stringify(stdout)});\nprocess.stderr.write(${JSON.stringify(stderr)});\nprocess.exitCode = 5;\n`);
    const result = spawnSync(process.execPath, [script('run-safe.mjs'), '--command', `node "${child}"`, '--timeout-sec', '120'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 150000, windowsHide: true, maxBuffer: 4 * large.length,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 5, `${name}: ${result.stderr}`);
    assert.equal(result.stdout.length, expected.length, name);
    assert.ok(result.stdout === expected, `${name}: relayed output differs`);
  }
});

test('run-safe relays the exit code of the last command', () => {
  for (const [command, expected] of [
    ['node -e "process.exit(5)"', 5],
    ['node -e "process.exit(5)" # a trailing comment', 5],
    ['node -e "process.exit(5)"; node -e "process.exit(0)"', 0],
    ['node -e "process.exit(0)"', 0],
  ]) {
    const result = run('run-safe.mjs', ['--command', command, '--timeout-sec', '60']);
    assert.equal(result.status, expected, `${command}: ${result.stderr}`);
  }
});

// A local upstream with one release tag, so toolkit-check runs without the network.
function toolkitUpstream(temporary) {
  const upstream = path.join(temporary, 'upstream');
  fs.mkdirSync(upstream);
  fixtureGit(upstream, 'init', '-q');
  fs.writeFileSync(path.join(upstream, 'README.md'), 'upstream\n');
  fixtureGit(upstream, 'add', '.');
  fixtureGit(upstream, 'commit', '-q', '-m', 'release');
  fixtureGit(upstream, 'tag', 'v0.0.1');
  return { upstream, commit: fixtureGit(upstream, 'rev-parse', 'HEAD').trim() };
}

function writeTree(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}

const staleLines = (stdout) => stdout.split(/\r?\n/).filter((line) => /^ {2}\S/.test(line));

test('toolkit-check lists references in tracked consumer files that the pinned version does not have', (context) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-check-stale-'));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const { upstream, commit } = toolkitUpstream(temporary);

  // A vendored package: build/ plus the install/ bootstrap, tracked in the consumer. Its payload
  // list is read from build/provenance.json.
  const consumer = path.join(temporary, 'consumer');
  const payload = ['build/scripts/run-safe.mjs', 'build/skills/work/SKILL.md', 'install/init.mjs'].map((p) => ({ path: p }));
  writeTree(consumer, {
    '.copilot-toolkit/build/provenance.json': JSON.stringify({ sourceCommit: commit, payload }),
    '.copilot-toolkit/install/init.mjs': '',
    '.copilot-toolkit/README.md': 'The mount itself is not scanned: .copilot-toolkit/gone.md\n',
    '.github/copilot-instructions.md': [
      'Shipped: node .copilot-toolkit/build/scripts/run-safe.mjs --command "git status"',
      'Moved: pwsh .copilot-toolkit/scripts/run-safe.ps1',
      'Not shipped: node .copilot-toolkit/build/scripts/lint-public.mjs',
      'Backslashes: node .copilot-toolkit\\install\\init.mjs --build',
      'Link and placeholder: [work](.copilot-toolkit/build/skills/work/SKILL.md#step-1), .copilot-toolkit/build/skills/<name>/SKILL.md',
      'Reported once per line: [sync](.copilot-toolkit/install/sync.ps1#top) runs .copilot-toolkit/install/sync.ps1.',
      'Root-relative: node ./.copilot-toolkit/scripts/gone.mjs; pwsh .\\.copilot-toolkit\\scripts\\gone.ps1',
      'Generated with the build: .copilot-toolkit/build/provenance.json. Placeholder: .copilot-toolkit/scripts/...',
      'Decorated: **.copilot-toolkit/scripts/bold.mjs**, and does .copilot-toolkit/install/init.mjs:42 exist? See **.copilot-toolkit/scripts/bold-end.mjs**.',
    ].join('\n'),
    '.github/agents/helper.md': '[from a subfolder](../../.copilot-toolkit/scripts/linked.mjs) and [outside the repo](../../../.copilot-toolkit/scripts/elsewhere.mjs)\n[back](..\\..\\.copilot-toolkit\\scripts\\back.mjs) and a glob, .copilot-toolkit/scripts/*\n',
    '.vscode/tasks.json': '{ "command": "node .copilot-toolkit/scripts/task.mjs" }\n',
    'metrics/raw.json': '{"quote": ".copilot-toolkit/scripts/gone.mjs"}',
    'notes/huge.md': `${'x'.repeat(1024 * 1024)}\n.copilot-toolkit/scripts/gone.mjs\n`,
    'untracked.md': '.copilot-toolkit/scripts/gone.mjs',
  });
  fixtureGit(consumer, 'init', '-q');
  fixtureGit(consumer, 'add', '.copilot-toolkit', '.github', '.vscode', 'metrics', 'notes');

  const expected = [
    '  .github/agents/helper.md:1: ../../.copilot-toolkit/scripts/linked.mjs',
    '  .github/agents/helper.md:2: ..\\..\\.copilot-toolkit\\scripts\\back.mjs',
    '  .github/copilot-instructions.md:2: .copilot-toolkit/scripts/run-safe.ps1',
    '  .github/copilot-instructions.md:3: .copilot-toolkit/build/scripts/lint-public.mjs',
    '  .github/copilot-instructions.md:6: .copilot-toolkit/install/sync.ps1#top',
    '  .github/copilot-instructions.md:7: ./.copilot-toolkit/scripts/gone.mjs',
    '  .github/copilot-instructions.md:7: .\\.copilot-toolkit\\scripts\\gone.ps1',
    '  .github/copilot-instructions.md:9: .copilot-toolkit/scripts/bold.mjs',
    '  .github/copilot-instructions.md:9: .copilot-toolkit/scripts/bold-end.mjs',
    '  .vscode/tasks.json:1: .copilot-toolkit/scripts/task.mjs',
  ];
  for (const mount of [[], ['--mount-path', './.copilot-toolkit']]) {
    const result = run('toolkit-check.mjs', ['--consumer-root', consumer, '--repo', upstream, ...mount]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Mode {10}: vendored/);
    assert.match(result.stdout, /Status {8}: UP TO DATE/);
    assert.deepEqual(staleLines(result.stdout), expected, mount.join(' '));
    assert.match(result.stdout, /Stale refs {4}: 10 reference\(s\)/);
  }

  // The scan is local, so a failed upstream query still reports it.
  const offline = run('toolkit-check.mjs', ['--consumer-root', consumer, '--repo', path.join(temporary, 'no-such-upstream')]);
  assert.equal(offline.status, 1);
  assert.deepEqual(staleLines(offline.stdout), expected);
});

test('toolkit-check reads a submodule mount from disk until it is built, and says when it cannot scan', (context) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-check-submodule-'));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const { upstream, commit } = toolkitUpstream(temporary);
  const consumer = path.join(temporary, 'consumer');
  fs.mkdirSync(consumer);
  fixtureGit(consumer, 'init', '-q');
  fixtureGit(temporary, 'clone', '-q', upstream, path.join(consumer, '.copilot-toolkit'));
  writeTree(consumer, {
    '.gitmodules': '[submodule ".copilot-toolkit"]\n\tpath = .copilot-toolkit\n\turl = ../upstream\n',
    'AGENTS.md': 'Source: .copilot-toolkit/README.md. Runtime: .copilot-toolkit/build/scripts/run-safe.mjs\n',
  });
  fixtureGit(consumer, 'add', '.gitmodules', 'AGENTS.md');
  const check = () => run('toolkit-check.mjs', ['--consumer-root', consumer, '--repo', upstream]);

  // Not built: build/ is checked on disk, where nothing is, and the report says why.
  let result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Mode {10}: submodule/);
  assert.deepEqual(staleLines(result.stdout), ['  AGENTS.md:1: .copilot-toolkit/build/scripts/run-safe.mjs']);
  assert.match(result.stdout, /No \.copilot-toolkit\/build\/provenance\.json/);

  // Built from the checkout: the payload list settles it.
  writeTree(consumer, { '.copilot-toolkit/build/provenance.json': JSON.stringify({ sourceCommit: commit, payload: [{ path: 'build/scripts/run-safe.mjs' }] }) });
  result = check();
  assert.deepEqual(staleLines(result.stdout), []);
  assert.match(result.stdout, /Stale refs {4}: none \(1 tracked text files scanned\)/);

  // A consumer root that is not a Git work tree cannot be listed.
  const plain = path.join(temporary, 'plain');
  writeTree(plain, { '.copilot-toolkit/build/provenance.json': JSON.stringify({ sourceCommit: commit, payload: [] }) });
  result = run('toolkit-check.mjs', ['--consumer-root', plain, '--repo', upstream]);
  assert.match(result.stdout, /Mode {10}: vendored/);
  assert.match(result.stdout, /Stale refs {4}: not checked \(git ls-files failed/);
});

test('pr-review-config resolves prior-comments from the flag, then config.json, then read', (context) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-pr-review-config-'));
  context.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const localDir = path.join(repo, '.github', 'pr-review.local');
  const resolveConfig = (...flags) => {
    const result = run('pr-review-config.mjs', ['resolve', '--repo-path', repo, ...flags]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  // An unattended run passes a flag and writes nothing: either flag alone, or both.
  let resolved = resolveConfig('--prior-comments', 'ignore');
  assert.deepEqual([resolved.postMode, resolved.priorComments, resolved.priorCommentsSource, resolved.firstRun], ['confirm', 'ignore', 'cli', false]);
  resolved = resolveConfig('--post-mode', 'skip', '--prior-comments', 'ignore');
  assert.deepEqual([resolved.postMode, resolved.priorComments, resolved.priorCommentsSource], ['skip', 'ignore', 'cli']);
  assert.equal(fs.existsSync(localDir), false);

  // The first interactive run scaffolds both keys with their safe defaults.
  resolved = resolveConfig();
  assert.deepEqual([resolved.postMode, resolved.priorComments, resolved.priorCommentsSource, resolved.firstRun], ['confirm', 'read', 'default', true]);
  const scaffold = JSON.parse(fs.readFileSync(path.join(localDir, 'config.json'), 'utf8'));
  assert.deepEqual([scaffold['post-mode'], scaffold['prior-comments']], ['confirm', 'read']);

  fs.writeFileSync(path.join(localDir, 'config.json'), '{ "post-mode": "auto", "prior-comments": "Ignore" }');
  resolved = resolveConfig();
  assert.deepEqual([resolved.postMode, resolved.source, resolved.priorComments, resolved.priorCommentsSource], ['auto', 'local-file', 'ignore', 'local-file']);
  assert.equal(resolveConfig('--prior-comments', 'read').priorComments, 'read');

  // A file from before this key existed reads as "read" without a notice; a bad value says so.
  fs.writeFileSync(path.join(localDir, 'config.json'), '{ "post-mode": "confirm" }');
  resolved = resolveConfig();
  assert.deepEqual([resolved.priorComments, resolved.notice], ['read', undefined]);
  fs.writeFileSync(path.join(localDir, 'config.json'), '{ "post-mode": "confirm", "prior-comments": "skip" }');
  resolved = resolveConfig();
  assert.equal(resolved.priorComments, 'read');
  assert.match(resolved.notice, /no valid "prior-comments"/);
  // Values that are not strings fall back with a notice instead of throwing.
  fs.writeFileSync(path.join(localDir, 'config.json'), '{ "post-mode": { "toString": "auto" }, "prior-comments": 1 }');
  resolved = resolveConfig();
  assert.deepEqual([resolved.postMode, resolved.priorComments], ['confirm', 'read']);
  assert.match(resolved.notice, /no valid "post-mode"[\s\S]*no valid "prior-comments"/);

  const bad = run('pr-review-config.mjs', ['resolve', '--repo-path', repo, '--prior-comments', 'none']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--prior-comments must be one of read \| ignore/);
});

test('pr-review-config resolves post-mode as before for every kind of config.json', (context) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-pr-review-config-'));
  context.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const localDir = path.join(repo, '.github', 'pr-review.local');
  fs.mkdirSync(localDir, { recursive: true });
  for (const [content, flags, postMode, source, priorComments, notice] of [
    ['{"post-mode":"auto"}', [], 'auto', 'local-file', 'read', null],
    ['// c\n{"post-mode":"SKIP" /* x */, "prior-comments":"ignore"}', [], 'skip', 'local-file', 'ignore', null],
    ['{', [], 'confirm', 'default', 'read', /Could not parse/],
    ['null', [], 'confirm', 'default', 'read', /Could not parse/],
    ['{', ['--post-mode', 'auto'], 'auto', 'cli', 'read', /Could not parse/],
    ['{"post-mode":"yes"}', [], 'confirm', 'default', 'read', /no valid "post-mode"/],
    ['{}', [], 'confirm', 'default', 'read', /no valid "post-mode"/],
    ['{"post-mode":"auto","prior-comments":"ignore"}', ['--post-mode', 'CONFIRM'], 'confirm', 'cli', 'ignore', null],
    ['{"prior-comments":"ignore"}', ['--prior-comments', 'read'], 'confirm', 'default', 'read', /no valid "post-mode"/],
  ]) {
    fs.writeFileSync(path.join(localDir, 'config.json'), content);
    const result = run('pr-review-config.mjs', ['resolve', '--repo-path', repo, ...flags]);
    assert.equal(result.status, 0, result.stderr);
    const resolved = JSON.parse(result.stdout);
    const label = `${content} ${flags.join(' ')}`;
    assert.deepEqual([resolved.postMode, resolved.source, resolved.priorComments, resolved.firstRun, resolved.scaffolded], [postMode, source, priorComments, false, false], label);
    if (notice) assert.match(resolved.notice ?? '', notice, label);
    else assert.equal(resolved.notice, undefined, label);
    assert.equal(fs.readFileSync(path.join(localDir, 'config.json'), 'utf8'), content, `${label}: the file must not be rewritten`);
  }
});

test('lint-links reports missing link targets and toolkit paths that do not exist or do not ship', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-links-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'present.md'), '# Present\n');
  const doc = path.join(dir, 'doc.md');
  fs.writeFileSync(doc, [
    'Fine: [here](present.md#present), [site](https://example.com/x.md), [top](#top), ![img](./present.md).',
    'Broken link: [gone](missing.md) and [also](sub/missing.md "title").',
    'Inside a code span the link is an example: `[x](nowhere.md)`.',
    'Shipped: `node "{toolkit-root}/scripts/run-safe.mjs"`, {toolkit-root}/skills/work/SKILL.md, `{toolkit-root}/agents/`.',
    'Source only, not shipped: `node "{toolkit-root}/scripts/lint-public.mjs"`.',
    'Mounted: .copilot-toolkit/install/init.mjs, .copilot-toolkit/scripts/lint-public.mjs, .copilot-toolkit/build/skills/pr-review/SKILL.md.',
    'Mounted runtime without it: .copilot-toolkit/build/scripts/lint-public.mjs.',
    'Source paths: scripts/run-safe.mjs, `scripts/gone.mjs`, .github/agents/work-implementer.agent.md, .github/skills/nope/SKILL.md.',
    'Placeholders are skipped: {toolkit-root}/scripts/<name>.mjs, .github/agents/{name}.agent.md, .copilot-toolkit/build/skills/*/SKILL.md.',
    'Not toolkit paths: repos/x/scripts/gone.mjs, .github/pr-review.json, providers/gone.md, https://github.com/o/r/blob/main/scripts/gone.mjs.',
    '```pwsh',
    'node "{toolkit-root}/scripts/gone-in-fence.mjs" [not a link](gone.md)',
    '```',
    '<!-- lint-links: allow describes a file that ships later -->',
    'Planned: `{toolkit-root}/scripts/planned.mjs`.',
    'Titles: [a](missing-single.md \'t\'), [b](missing-paren.md (t)), [c](<missing space.md> "t").',
    'A double-backtick span is an example too: `` [x](nowhere.md) ``; so is {toolkit-root}/skills/future/...',
    'Fragments on toolkit paths: .github/skills/pr-review/SKILL.md#inputs and [ok](present.md#anchor).',
    'Reference style: [guide][g] and [ok][p].',
    '[g]: missing-ref.md',
    '[p]: present.md "Present"',
    '[^1]: A footnote, not a link.',
    'Template spelling: <toolkit-root>/scripts/run-safe.mjs and <toolkit-root>/scripts/lint-public.mjs.',
    'Emphasis and line suffixes: **{toolkit-root}/scripts/lint-public.mjs** and .github/skills/work/SKILL.md:42.',
    'More source paths: .copilot-toolkit/scripts/gone.mjs, install/gone.mjs, install/init.mjs.',
    '<!-- LINT-LINKS: Allow a fenced example of an older layout -->',
    '```pwsh',
    'node {toolkit-root}/scripts/old-one.mjs',
    'node {toolkit-root}/scripts/old-two.mjs',
    '```',
    'After the fence the check resumes: {toolkit-root}/scripts/after-fence.mjs',
    '',
    'Balanced parentheses: [g](guide(v2).md), and a code span that wraps: `[x](nowhere.md)',
    'continues here` before a link that [wraps',
    'across lines](missing-wrapped.md). A glob is a placeholder: {toolkit-root}/skills/future/*',
    'Nested text: [array[index]](missing-nested.md), [![badge](missing-badge.svg)](present.md), [![ok](present.md)](missing-outer.md).',
    'Dot segments: {toolkit-root}/./scripts/run-safe.mjs, .copilot-toolkit/build/skills/work/../pr-review/SKILL.md, {toolkit-root}/scripts/../../outside.mjs; [site](//example.com/docs).',
    '~~~markdown',
    '~~~js',
    '[example](missing-in-tilde-fence.md)',
    '~~~',
    'After the tilde fence: [y](missing-after-tilde.md)',
    'Queries and escapes: [q](present.md?plain=1), \\[literal](missing-escaped.md), \\\\[real](missing-after-backslash.md), \\![not an image](missing-link.md).',
    'Punctuation: did you run install/init.mjs? Run **{toolkit-root}/scripts/lint-public.mjs**. See scripts/run-safe.mjs?v=1, .github/skills/work/SKILL.md:12-20, .copilot-toolkit/build/provenance.json!',
    '<!-- lint-links: allow a link to a file that is written later -->',
    'Allowed link: [later](missing-allowed.md)',
    '- A list item with a stray ` backtick',
    '- and a later item whose [link](missing-in-list.md) must still be checked `',
    '<!-- lint-links: allow a definition written later -->',
    '[later]: missing-allowed-definition.md',
    'Escaped ticks: \\`[t](missing-escaped-tick.md)\\` are not a code span.',
    '[g2]:',
    '  missing-next-line.md',
    '- ~~~markdown',
    '  [example](missing-in-list-fence.md)',
    '  ~~~',
    'After the list fence: [z](missing-after-list-fence.md)',
    '```text',
    'An unclosed fence: [not checked](missing-in-open-fence.md), but {toolkit-root}/scripts/in-open-fence.mjs is',
  ].join('\n'));

  const result = run('lint-links.mjs', [dir]);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    `${doc}:2: missing.md`,
    `${doc}:2: sub/missing.md`,
    `${doc}:5: {toolkit-root}/scripts/lint-public.mjs`,
    `${doc}:7: .copilot-toolkit/build/scripts/lint-public.mjs`,
    `${doc}:8: scripts/gone.mjs`,
    `${doc}:8: .github/skills/nope/SKILL.md`,
    `${doc}:12: {toolkit-root}/scripts/gone-in-fence.mjs`,
    `${doc}:16: missing-single.md`,
    `${doc}:16: missing-paren.md`,
    `${doc}:16: missing space.md`,
    `${doc}:20: missing-ref.md`,
    `${doc}:23: <toolkit-root>/scripts/lint-public.mjs`,
    `${doc}:24: {toolkit-root}/scripts/lint-public.mjs`,
    `${doc}:25: .copilot-toolkit/scripts/gone.mjs`,
    `${doc}:25: install/gone.mjs`,
    `${doc}:31: {toolkit-root}/scripts/after-fence.mjs`,
    `${doc}:33: guide(v2).md`,
    `${doc}:34: missing-wrapped.md`,
    `${doc}:36: missing-nested.md`,
    `${doc}:36: missing-badge.svg`,
    `${doc}:36: missing-outer.md`,
    `${doc}:37: {toolkit-root}/scripts/../../outside.mjs`,
    `${doc}:42: missing-after-tilde.md`,
    `${doc}:43: missing-after-backslash.md`,
    `${doc}:43: missing-link.md`,
    `${doc}:44: {toolkit-root}/scripts/lint-public.mjs`,
    `${doc}:48: missing-in-list.md`,
    `${doc}:51: missing-escaped-tick.md`,
    `${doc}:52: missing-next-line.md`,
    `${doc}:57: missing-after-list-fence.md`,
    `${doc}:59: {toolkit-root}/scripts/in-open-fence.mjs`,
  ]);

  assert.equal(run('lint-links.mjs', [path.join(dir, 'present.md')]).status, 0);
  assert.equal(run('lint-links.mjs', [path.join(dir, 'absent')]).status, 2);
});

test('lint-links requires a shipped document to link only to files that ship with it', (context) => {
  // A copy of the gate with its own root, so the fixture can be a shipped path such as
  // .github/skills/work/SKILL.md without touching this checkout.
  const toolkit = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-links-runtime-'));
  context.after(() => fs.rmSync(toolkit, { recursive: true, force: true }));
  const copy = (rel, text = fs.readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)))) => {
    fs.mkdirSync(path.dirname(path.join(toolkit, rel)), { recursive: true });
    fs.writeFileSync(path.join(toolkit, rel), text);
  };
  for (const rel of ['scripts/lint-links.mjs', 'scripts/cli-args.mjs', 'scripts/markdown-code.mjs', 'install/runtime.mjs']) copy(rel);
  copy('README.md', '# Source only\n');
  copy('.github/skills/work/shared.md', '# Shipped\n');
  copy('.github/skills/work/draft.md', '# In source, not in runtimeFiles\n');
  copy('.github/skills/work/SKILL.md', [
    'Ships with it: [shared](shared.md), [rules](../pr-review/rules.md).',
    'Exists in source only: [draft](draft.md), [readme](../../../README.md).',
  ].join('\n'));
  copy('.github/skills/pr-review/rules.md', '# Shipped\n');
  // The build writes a fragment into files in other directories, so no relative link fits all of them.
  copy('.github/fragments/shared-text.md', 'See [rules](../skills/pr-review/rules.md), [the anchor](#rules) and `{toolkit-root}/skills/work/shared.md`.\n');

  const skill = path.join(toolkit, '.github', 'skills', 'work', 'SKILL.md');
  const fragment = path.join(toolkit, '.github', 'fragments', 'shared-text.md');
  const result = spawnSync(process.execPath, [path.join(toolkit, 'scripts', 'lint-links.mjs'), skill, fragment], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    `${skill}:2: draft.md (not in the built runtime)`,
    `${skill}:2: ../../../README.md (not in the built runtime)`,
    `${fragment}:1: ../skills/pr-review/rules.md (relative link in a fragment)`,
  ]);
});

// A host workspace holding a clone of a repository with a PR branch, as /pr-review runs in L2 mode.
function reviewWorkspace(context) {
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-worktree-')));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  fixtureGit(workspace, 'init', '--quiet');
  const source = path.join(workspace, 'source');
  fs.mkdirSync(source);
  fixtureGit(source, 'init', '--quiet');
  fixtureGit(source, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  fs.writeFileSync(path.join(source, 'README.md'), 'base\n');
  fixtureGit(source, 'add', '--all');
  fixtureGit(source, 'commit', '--quiet', '-m', 'base');
  fixtureGit(source, 'checkout', '--quiet', '-b', 'feature');
  fs.writeFileSync(path.join(source, 'sentinel.txt'), 'pr-head-sentinel\n');
  fixtureGit(source, 'add', '--all');
  fixtureGit(source, 'commit', '--quiet', '-m', 'feature');
  fixtureGit(source, 'checkout', '--quiet', 'main');
  fixtureGit(workspace, 'clone', '--quiet', source, 'repo');
  const worktreeCommand = (command, prId, extra = []) => {
    const result = run('pr-review-worktree.mjs', [command, '--repo-path', 'repo', '--repo', 'r', '--pr-id', prId, ...extra], workspace);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return {
    workspace,
    setup: (prId) => worktreeCommand('setup', prId, ['--source', 'feature', '--target', 'main']),
    cleanup: (prId) => worktreeCommand('cleanup', prId),
    // --ignored lists what .gitignore files hide (!!), the same rules workspace search applies.
    status: () => fixtureGit(workspace, 'status', '--porcelain', '--untracked-files=all', '--ignored'),
    registered: () => fixtureGit(path.join(workspace, 'repo'), 'worktree', 'list', '--porcelain'),
  };
}

const leafStamp = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/\D/g, '').slice(0, 14);

test('pr-review-worktree gives every review a new leaf and sweeps leftovers by the age in their name', (context) => {
  const { workspace, setup, cleanup, status, registered } = reviewWorkspace(context);
  const seed = (rel) => {
    const dir = path.join(workspace, 'pr-review-worktree', rel);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'file.txt'), 'x\n');
    return dir;
  };
  const hour = 60 * 60 * 1000;
  const expired = seed(`other/9/${leafStamp(25 * hour)}-aaaa`);
  const concurrent = seed(`other/9/${leafStamp(hour)}-bbbb`);
  const legacy = seed('other/8/worktree-2');
  const samePr = seed(`r/1/${leafStamp(hour)}-cccc`);
  const notALeaf = seed('other/9/notes');
  // A real worktree another repository registered, past its time.
  fixtureGit(workspace, 'clone', '--quiet', path.join(workspace, 'source'), 'other-repo');
  const foreign = path.join(workspace, 'pr-review-worktree', 'other', '7', `${leafStamp(25 * hour)}-dddd`);
  fixtureGit(path.join(workspace, 'other-repo'), 'worktree', 'add', '--quiet', '--detach', foreign);

  const first = setup('1');
  assert.match(path.basename(first.worktree), /^\d{14}-[0-9a-f]{4}$/);
  // Every path on stdout uses `/`, also on Windows.
  const slash = (p) => p.split(path.sep).join('/');
  assert.equal(path.posix.dirname(first.worktree), slash(path.join(workspace, 'pr-review-worktree', 'r', '1')));
  assert.equal(first.outDir, slash(path.join(workspace, 'pr-review', 'r', '1')));
  assert.equal(first.diffFile, `${first.outDir}/diff.txt`);
  assert.equal(first.searchGlob, `${slash(path.relative(workspace, first.worktree))}/**`);
  assert.match(fs.readFileSync(path.join(first.worktree, 'sentinel.txt'), 'utf8'), /^pr-head-sentinel\r?\n$/);
  assert.equal(first.orphans, undefined);
  assert.deepEqual(first.warnings.filter((w) => /leftover/.test(w)), []);
  for (const gone of [expired, legacy, samePr, foreign]) assert.equal(fs.existsSync(gone), false, gone);
  assert.doesNotMatch(fixtureGit(path.join(workspace, 'other-repo'), 'worktree', 'list', '--porcelain'), /dddd/);
  for (const kept of [concurrent, notALeaf]) assert.equal(fs.existsSync(kept), true, kept);
  assert.equal(fs.existsSync(path.join(concurrent, '.gitignore')), false);
  assert.match(status(), new RegExp(`^\\?\\? pr-review-worktree/r/1/${path.basename(first.worktree)}/$`, 'm'));
  assert.doesNotMatch(status(), /^!! pr-review-worktree/m);

  // A re-review of the same PR after a run that never cleaned up.
  const second = setup('1');
  assert.notEqual(second.worktree, first.worktree);
  assert.equal(fs.existsSync(first.worktree), false);
  assert.doesNotMatch(registered(), new RegExp(path.basename(first.worktree)));
  assert.match(registered(), new RegExp(path.basename(second.worktree)));

  assert.deepEqual(cleanup('1'), { removed: true, paths: [second.worktree] });
  assert.equal(fs.existsSync(path.join(workspace, 'pr-review-worktree', 'r')), false);
  assert.doesNotMatch(registered(), new RegExp(path.basename(second.worktree)));
});

test('pr-review-worktree hides a leaf it cannot delete and never hides a live one', {
  // A directory without write permission is the portable way to make a delete fail; Windows ignores it and root bypasses it.
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, (context) => {
  const { setup, cleanup, status } = reviewWorkspace(context);
  const first = setup('1');
  const held = path.join(first.worktree, 'held');
  fs.mkdirSync(held);
  fs.writeFileSync(path.join(held, 'file.txt'), 'x\n');
  fs.chmodSync(held, 0o555);
  const line = (marker, tree) => new RegExp(`^${marker} pr-review-worktree/r/\\d/${path.basename(tree)}/`, 'm');
  // A live tree is listed as untracked and nothing in it is ignored; a hidden leftover is only ignored.
  const assertLive = (tree) => { const s = status(); assert.match(s, line('\\?\\?', tree)); assert.doesNotMatch(s, line('!!', tree)); };
  const assertHidden = (tree) => { const s = status(); assert.match(s, line('!!', tree)); assert.doesNotMatch(s, line('\\?\\?', tree)); };
  try {
    const cleaned = cleanup('1');
    assert.equal(cleaned.removed, false);
    assert.deepEqual(cleaned.leaked.map(({ path: p, hidden }) => ({ path: p, hidden })), [{ path: first.worktree, hidden: true }]);
    assert.match(cleaned.hint, /hidden/);
    assert.equal(fs.readFileSync(path.join(first.worktree, '.gitignore'), 'utf8'), '*\n');
    assertHidden(first.worktree);

    // A concurrent review of another PR: its live tree is visible; the young leftover stays, still hidden.
    const other = setup('2');
    assert.equal(fs.existsSync(first.worktree), true);
    assertLive(other.worktree);
    assertHidden(first.worktree);

    // The same PR again: the leftover still cannot go and stays hidden; the new live tree is visible.
    const again = setup('1');
    assert.match(again.warnings.join('\n'), /hidden from git and search by a leaf \.gitignore/);
    assertLive(again.worktree);
    assertLive(other.worktree);
    assertHidden(first.worktree);
  } finally {
    fs.chmodSync(held, 0o755);
  }
  // Once released, the next review of the PR deletes it.
  setup('1');
  assert.equal(fs.existsSync(first.worktree), false);
});

test('pr-review-worktree never follows a .gitignore symlink from the PR when it hides a leftover', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, (context) => {
  const { workspace, setup, cleanup } = reviewWorkspace(context);
  const first = setup('1');
  const outside = path.join(workspace, 'outside.txt');
  fs.writeFileSync(outside, 'keep\n');
  fs.symlinkSync(outside, path.join(first.worktree, '.gitignore'));
  // A leaf whose own entries cannot be removed keeps the symlink after the failed delete.
  fs.chmodSync(first.worktree, 0o555);
  try {
    const cleaned = cleanup('1');
    assert.deepEqual(cleaned.leaked.map(({ hidden }) => hidden), [false]);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep\n');
  } finally {
    fs.chmodSync(first.worktree, 0o755);
  }
});
test('kusto-rest rejects bad usage with exit 2 before asking az for a token', () => {
  const cluster = ['--cluster', 'https://cluster.example'];
  for (const [args, message] of [
    [[], /expected at least 1 argument/],
    [['frob', ...cluster], /first argument must be "query" or "show"/],
    [['query', '--db', 'd', '--query', 'T'], /query needs --cluster/],
    [['query', '--cluster', 'http://cluster.example', '--db', 'd', '--query', 'T'], /--cluster must be https/],
    [['query', '--cluster', 'https://cluster.example/d', '--db', 'd', '--query', 'T'], /no path/],
    [['query', ...cluster, '--query', 'T'], /query needs --db/],
    [['query', ...cluster, '--db', 'd'], /exactly one of --query-file or --query/],
    [['query', ...cluster, '--db', 'd', '--query', '// clean up\n.drop table T'], /control command .* is refused/],
    [['query', ...cluster, '--db', 'd', '--query', 'T', '--max-rows', '0'], /--max-rows must be a whole number/],
    [['query', ...cluster, '--db', 'd', '--query-file', 'missing.kql'], /cannot read --query-file/],
    [['show', 'everything', ...cluster], /show needs one of: databases \| tables \| table-schema \| functions/],
    [['show', 'toString', ...cluster], /show needs one of/],
    [['show', 'tables', ...cluster], /show tables needs --db/],
    [['show', 'table-schema', ...cluster, '--db', 'd'], /show table-schema needs --table/],
    [['show', 'table-schema', ...cluster, '--db', 'd', '--table', "T'] | .drop"], /--table must be a table name/],
    [['show', 'tables', ...cluster, '--db', 'd', '--query', 'T'], /show takes no query/],
  ]) {
    const result = run('kusto-rest.mjs', args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, message, args.join(' '));
    assert.doesNotMatch(result.stderr, /az login|token/);
  }
});

test('kusto-rest reads the primary result, caps its rows and explains a refused token', async () => {
  const kusto = await import('./kusto-rest.mjs');
  assert.equal(kusto.clusterOrigin('https://Cluster.Example/'), 'https://cluster.example');
  assert.equal(kusto.isControlCommand('\uFEFF// note\n\n  .show tables'), true);
  assert.equal(kusto.isControlCommand('T\n| where Name == ".show"\n| take 1'), false);

  const response = { Tables: [
    { TableName: 'Table_0', Columns: [{ ColumnName: 'State', ColumnType: 'string' }, { ColumnName: 'Events', DataType: 'Int64' }],
      Rows: [['TEXAS', 3], ['KANSAS', 2], ['IOWA', 1]] },
    { TableName: 'Table_1', Columns: [{ ColumnName: 'Status', ColumnType: 'string' }], Rows: [['done']] },
  ] };
  const result = kusto.primaryResult(response, 2);
  assert.deepEqual(result, {
    columns: [{ name: 'State', type: 'string' }, { name: 'Events', type: 'Int64' }],
    rows: [['TEXAS', 3], ['KANSAS', 2]], rowCount: 3, truncated: true,
  });
  const rendered = kusto.render(result);
  assert.deepEqual(JSON.parse(rendered), result);
  assert.equal(rendered.trimEnd().split('\n').length, result.rows.length + 2);
  assert.throws(() => kusto.primaryResult({}, 2), { code: 4 });
  // A long beyond 2^53 keeps its digits from the raw reply to the printed rows.
  const longs = kusto.parseReply('{"Tables":[{"Columns":[{"ColumnName":"Id","ColumnType":"long"}],"Rows":[[9007199254740993],[-9223372036854775808],[42],[1.5],[1e20]]}]}');
  // A real in exponent notation stays a number, however large.
  assert.match(kusto.render(kusto.primaryResult(longs, 10)), /\[9007199254740993\],\r?\n {2}\[-9223372036854775808\],\r?\n {2}\[42\],\r?\n {2}\[1\.5\],\r?\n {2}\[100000000000000000000\]/);

  // HTTP 200 with incomplete rows: a limit hit is reported in Exceptions, an error in the QueryStatus table.
  kusto.assertComplete(response);
  const statusColumns = [{ ColumnName: 'Severity' }, { ColumnName: 'StatusDescription' }];
  const contents = (...kinds) => ({ Columns: [{ ColumnName: 'Ordinal' }, { ColumnName: 'Kind' }], Rows: kinds.map((k, i) => [i, k]) });
  const status = (severity) => ({ Tables: [response.Tables[0],
    { Columns: statusColumns, Rows: [[4, 'Query completed successfully'], [severity, 'Low memory condition']] },
    contents('QueryResult', 'QueryStatus')] });
  kusto.assertComplete(status(3));
  // Result tables with the same column names are data, not status.
  const logRows = { Columns: statusColumns, Rows: [[2, 'Application error']] };
  kusto.assertComplete({ Tables: [logRows] });
  kusto.assertComplete({ Tables: [logRows, logRows, contents('QueryResult', 'QueryResult')] });
  assert.throws(() => kusto.assertComplete(status(2)), { code: 4, message: /did not complete.*Low memory condition/ });
  assert.throws(() => kusto.assertComplete({ ...response, Exceptions: [{ error: { message: 'exceed the set limit of 500000 records' } }] }),
    { code: 4, message: /did not complete.*500000 records/ });

  assert.match(kusto.httpError(401, '{"error":{"@message":"expired"}}', 'https://c.example'), /HTTP 401 .*az login[\s\S]*expired/);
  assert.match(kusto.httpError(403, '{"error":{"message":"denied"}}', 'https://c.example'), /not authorized on this cluster or database[\s\S]*denied/);
  assert.match(kusto.httpError(400, 'plain text', 'https://c.example'), /HTTP 400 from https:\/\/c\.example\.\nplain text/);
});

test('pr-review-assemble lint matches auto-link patterns only in text a host would auto-link', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-lint-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const out = path.join(workspace, 'pr-review', 'r', '1');
  fs.mkdirSync(out, { recursive: true });
  const sha = '49cc83de364b005dfabb578dcbe2bfe11b8429a2';
  fs.writeFileSync(path.join(out, 'pr-comment.md'), [
    `- [ ] **[Medium]** [scripts/run-safe.mjs#L110-L111](https://github.com/o/r/blob/${sha}/scripts/run-safe.mjs#L110-L111) -- see [${sha.slice(0, 7)}](https://github.com/o/r/commit/${sha})`,
    `Inline code is safe: \`${sha.slice(0, 7)}\` and \`#12\`; so is a bare URL https://github.com/o/r/blob/${sha}/a.md and <https://github.com/o/r/pull/12>; a qualified o/r#12 is too.`,
    '```text',
    `fenced ${sha} and #12`,
    '```',
    `A bare ${sha.slice(0, 9)} in prose.`,
    'And a bare #12 in prose.',
    'A one-line ```x``` is inline code, not a fence: #13.',
    'A span with a shorter run inside: ``#14 ` literal``.',
    '```',
    '```text is not a closing fence, #15',
    '```',
  ].join('\n'));
  fs.writeFileSync(path.join(workspace, 'patterns.json'), JSON.stringify([
    { pattern: '\\b[0-9a-f]{7,40}\\b', autoLinksTo: 'commit', safeReplacement: 'link or inline code' },
    { pattern: '(?<!\\w)#\\d+', autoLinksTo: 'issue', safeReplacement: '[N]' },
  ]));
  const result = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1', '--patterns', 'patterns.json'], workspace);
  assert.equal(result.status, 3, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.relativeLinks, []);
  assert.deepEqual(report.autoLinks.map(({ pattern, lines }) => ({ pattern, lines })), [
    { pattern: '\\b[0-9a-f]{7,40}\\b', lines: [6] },
    { pattern: '(?<!\\w)#\\d+', lines: [7, 8] },
  ]);
});

test('pr-review-assemble comment folds the design section between intent and validation', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-comment-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const sections = path.join(workspace, 'pr-review', 'r', '1', 'sections');
  fs.mkdirSync(sections, { recursive: true });
  for (const [file, text] of [
    ['05-tldr.md', '## TL;DR\n\n**Verdict: Request Changes**\n'],
    ['10-intent.md', '## Intent & Approach\n\nIntent body.\n'],
    ['15-design.md', '## Design Review\n\nDesign body.\n'],
    ['20-logic.md', '## Logic Analysis\n\nLogic body.\n'],
    ['50-validation.md', '## Finding Validation\n\nValidation body.\n'],
  ]) fs.writeFileSync(path.join(sections, file), text);
  fs.writeFileSync(path.join(sections, '..', 'review.json'), '{}');
  const meta = (value) => {
    fs.writeFileSync(path.join(workspace, 'meta.json'), JSON.stringify(value));
    const result = run('pr-review-assemble.mjs', ['comment', '--repo', 'r', '--pr-id', '1', '--meta', 'meta.json'], workspace);
    assert.equal(result.status, 0, result.stderr);
    return { report: JSON.parse(result.stdout), body: fs.readFileSync(path.join(workspace, 'pr-review', 'r', '1', 'pr-comment.md'), 'utf8') };
  };

  const folded = meta({ model: 'm', version: 'v0' });
  assert.deepEqual(folded.report.collapsed, ['intent', 'design', 'validation']);
  assert.match(folded.body, /<summary><strong>Design Review — pre-validation; Action Items carry the validated verdicts<\/strong><\/summary>\n\nDesign body\./);
  assert.ok(folded.body.indexOf('Intent body.') < folded.body.indexOf('Design body.'));
  assert.ok(folded.body.indexOf('Design body.') < folded.body.indexOf('Validation body.'));
  assert.ok(!folded.body.includes('## Design Review'));
  assert.ok(!folded.body.includes('Logic body.'));

  const flat = meta({ model: 'm', version: 'v0', collapse: ['intent', 'validation'] });
  assert.match(flat.body, /## Design Review\n\nDesign body\./);
});

const reviewResult = (overrides = {}) => ({
  headSha: '8fa45fe3ea15f36a5290edafb4a60aa36ea48c57',
  verdict: 'Request Changes',
  summary: 'The PR moves the loader; one caller breaks.',
  metrics: { riskLevel: 'Medium', filesChanged: 3, linesAdded: 10, linesDeleted: 2, logicComplexity: 'Low', testCoverage: 'Gap', designFit: 'Fits with concerns' },
  actionItems: [
    { severity: 'Low', kinds: ['Style'], path: 'a/b.mjs', startLine: 3, url: 'https://x.test/a/b.mjs#L3', description: 'Rename it.', source: 'quality' },
    { severity: 'Medium', kinds: ['Design'], path: 'c.md', startLine: 4, endLine: 9, url: 'https://x.test/c.md#L4-L9', description: 'Re-implements the loader.', source: 'design', validation: 'confirmed' },
    { severity: 'Medium', kinds: ['Bug'], needsConfirm: true, path: 'e.mjs', startLine: 2, url: 'https://x.test/e.mjs#L2', description: 'Depends on a runtime flag.', source: 'impact', validation: 'unverifiable' },
    { severity: 'High', kinds: ['Bug'], blocking: true, path: 'd.mjs', startLine: 1, url: 'https://x.test/d.mjs#L1', description: 'Crashes on `--x`.', source: 'logic', validation: 'upgraded' },
  ],
  notActioned: [{ description: 'The README wording', reason: 'out of scope, as the description says' }],
  ...overrides,
});

function assembleWorkspace(context, prefix) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const out = path.join(workspace, 'pr-review', 'r', '1');
  fs.mkdirSync(path.join(out, 'sections'), { recursive: true });
  const tldr = (result) => {
    fs.writeFileSync(path.join(out, 'result.json'), typeof result === 'string' ? result : JSON.stringify(result));
    return run('pr-review-assemble.mjs', ['tldr', '--repo', 'r', '--pr-id', '1'], workspace);
  };
  const comment = (meta) => {
    fs.writeFileSync(path.join(workspace, 'meta.json'), JSON.stringify(meta));
    return run('pr-review-assemble.mjs', ['comment', '--repo', 'r', '--pr-id', '1', '--meta', 'meta.json'], workspace);
  };
  const read = (file) => fs.readFileSync(path.join(out, file), 'utf8');
  return { workspace, out, tldr, comment, read };
}

test('pr-review-assemble tldr sorts and numbers the Action Items and renders the TL;DR and review.json from result.json', (context) => {
  const { tldr, read } = assembleWorkspace(context, 'pr-review-tldr-');
  const result = tldr(reviewResult({ cleanMode: true, coverage: { analyzed: ['d.mjs'], skipped: ['vendor/x.js'] } }));
  assert.equal(result.status, 0, result.stderr);
  const { verdict, actionItems, blockingIssues } = JSON.parse(result.stdout);
  assert.deepEqual([verdict, actionItems, blockingIssues], ['Request Changes', 4, 1]);
  const text = read('sections/05-tldr.md');
  assert.ok(text.startsWith('## TL;DR\n\n**Verdict: Request Changes**\n\nThe PR moves the loader; one caller breaks.\n\n| Metric | Value |\n'), text);
  for (const row of ['| Lines Changed | 10 / 2 |', '| Design Fit | Fits with concerns |', '| Blocking Issues | 1 |',
    '> Clean mode: earlier PR comments were not read, so this review may repeat feedback already given.']) assert.ok(text.includes(row), row);
  assert.ok(text.includes(['## Action Items', '', '4 items for author response (tags per tags.md — Severity -> Kind -> Confidence):', '',
    '- [ ] **[High]** **[Bug]** `A1` [d.mjs#L1](https://x.test/d.mjs#L1) -- Crashes on `--x`.',
    '- [ ] **[Medium]** **[Bug]** **[needs-confirm]** `A2` [e.mjs#L2](https://x.test/e.mjs#L2) -- Depends on a runtime flag.',
    '- [ ] **[Medium]** **[Design]** `A3` [c.md#L4-L9](https://x.test/c.md#L4-L9) -- Re-implements the loader.',
    '- [ ] **[Low]** **[Style]** `A4` [a/b.mjs#L3](https://x.test/a/b.mjs#L3) -- Rename it.', '',
    '**Not Action Items** (no change asked in this PR):', '', '- The README wording -- out of scope, as the description says', '',
    '### Coverage Note', '', '- Analyzed in depth: `d.mjs`', '- Skipped: `vendor/x.js`', ''].join('\n')), text);

  const data = JSON.parse(read('review.json'));
  assert.equal(data.schema, 'pr-review/v1');
  assert.deepEqual([data.repo, data.prId, data.headSha, data.blockingIssues, data.cleanMode], ['r', 1, reviewResult().headSha, 1, true]);
  assert.deepEqual(Object.keys(data.metrics), ['riskLevel', 'filesChanged', 'linesAdded', 'linesDeleted', 'logicComplexity', 'testCoverage', 'designFit']);
  assert.deepEqual(data.actionItems.at(-1), { id: 'A4', severity: 'Low', kinds: ['Style'], needsConfirm: false, blocking: false,
    path: 'a/b.mjs', startLine: 3, endLine: 3, description: 'Rename it.', source: 'quality', validation: null });
  assert.deepEqual(data.actionItems.map((it) => it.id), ['A1', 'A2', 'A3', 'A4']);
  assert.ok(!JSON.stringify(data).includes('https:'));

  assert.equal(tldr(reviewResult({ verdict: 'Approve', actionItems: [], notActioned: undefined })).status, 0);
  assert.match(read('sections/05-tldr.md'), /## Action Items\n\n\(none\)\n$/);
  assert.deepEqual(JSON.parse(read('review.json')).notActioned, []);
});

test('pr-review-assemble tldr refuses a result.json it cannot trust, names every problem and leaves no TL;DR behind', (context) => {
  const { out, tldr } = assembleWorkspace(context, 'pr-review-tldr-bad-');
  assert.equal(tldr(reviewResult()).status, 0);
  const items = reviewResult().actionItems;
  const result = tldr(reviewResult({
    verdict: 'Approve',
    summary: 'Two\nlines.',
    extra: 1,
    actionItems: [
      { ...items[0], kind: 'Bug', description: '**[Low]** Rename it.' },
      { ...items[1], source: 'logic' },
      { ...items[2], validation: undefined, needsConfirm: false },
      { ...items[3], needsConfirm: true, validation: 'refuted' },
      { ...items[0], path: '/abs/x.mjs', startLine: 5, endLine: 4, url: 'x.mjs#L5' },
      { ...items[0], path: 'a/../b.mjs', severity: 'Minor' },
      { ...items[1], severity: 'High' },
      { ...items[1], validation: 'theoretical' },
      { ...items[0], severity: 'Medium', kinds: ['Bug'], validation: 'confirmed', needsConfirm: true },
      { ...items[3], severity: 'Medium', validation: 'theoretical' },
    ],
    notActioned: [{ description: '**[Low]** An old item', reason: 'refuted' }],
  }));
  assert.equal(result.status, 1, result.stdout);
  const { problems } = JSON.parse(result.stderr);
  for (const expected of [
    'extra: unknown field', 'summary: one paragraph', 'actionItems[0].kind: unknown field', 'actionItems[0].description: the text only',
    'actionItems[1].kinds: Design only on a finding of pr-design-reviewer', 'actionItems[2].validation: the validator verdict',
    'actionItems[3].validation: a refuted finding stays only as a Nit', 'actionItems[3].blocking: true only on',
    'actionItems[4].path: the repo-relative path', 'actionItems[4].endLine:', 'actionItems[4].url:',
    'actionItems[5].path:', 'actionItems[5].severity: "Minor", not one of High | Medium | Low | Nit', 'verdict: "Request Changes": 2 item(s) block',
    'notActioned[0].description: the finding without tags',
    'actionItems[6].blocking: true on a Design finding at High without needsConfirm', 'actionItems[7].severity: "Low" on a theoretical Design finding',
    'actionItems[8].needsConfirm: false on a confirmed finding', 'actionItems[9].blocking: false on a theoretical finding',
  ]) assert.ok(problems.some((p) => p.startsWith(expected)), `${expected}\n${problems.join('\n')}`);
  for (const file of ['sections/05-tldr.md', 'review.json']) assert.equal(fs.existsSync(path.join(out, file)), false, file);

  const broken = tldr('{ "verdict": ');
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /result\.json is not valid JSON/);
});

test('pr-review-assemble tldr accepts every tag of the allowlist the review agents carry, and no other', (context) => {
  const { tldr } = assembleWorkspace(context, 'pr-review-tags-');
  const allowlist = fs.readFileSync(fileURLToPath(new URL('../.github/fragments/pr-review-tag-allowlist.md', import.meta.url)), 'utf8');
  const set = (re) => re.exec(allowlist)[1].split('/').map((tag) => tag.replace(/`/g, '').trim());
  const severities = set(/one Severity \(([^)]*)\)/);
  const kinds = set(/optional Kind \(([^;]*);/);
  assert.ok(severities.length === 4 && kinds.includes('Design'), `${severities} ${kinds}`);
  const item = (severity, kind) => ({ severity, kinds: [kind], path: 'a.mjs', startLine: 1, url: 'https://x.test/a.mjs#L1',
    description: 'd', source: kind === 'Design' ? 'design' : 'logic', validation: ['High', 'Medium'].includes(severity) ? 'confirmed' : null,
    blocking: kind === 'Design' && severity === 'High' });
  const linkFirst = { ...item('Low', 'Docs'), description: '[b.md#L2](https://x.test/b.md#L2) still names the old file.' };
  const nestedLink = { ...item('Low', 'Docs'), description: '[src/app/[id]/page.tsx#L2](https://x.test/page) still names it.' };
  const all = tldr(reviewResult({ verdict: 'Request Changes', actionItems: [...severities.flatMap((s) => kinds.map((k) => item(s, k))), linkFirst, nestedLink],
    notActioned: [{ description: '[app/[id]/x.tsx#L1](https://x.test/x) an old finding', reason: 'out of scope' }] }));
  assert.equal(all.status, 0, all.stderr);
  const other = tldr(reviewResult({ verdict: 'Approve', actionItems: [item('Low', 'Suggestion')], notActioned: [] }));
  assert.equal(other.status, 1);
  assert.match(other.stderr, /actionItems\[0\]\.kinds\[0\]: \\"Suggestion\\", not one of/);
});

test('pr-review-assemble comment puts review.json first in the comment, as a hidden block no text can end early', (context) => {
  const { workspace, out, tldr, comment, read } = assembleWorkspace(context, 'pr-review-data-');
  fs.writeFileSync(path.join(out, 'sections', '10-intent.md'), '## Intent & Approach\n\nIntent body.\n');
  assert.equal(tldr(reviewResult({ summary: 'One `a-->b` case and a --!> marker; see [the doc](https://x.test/d).' })).status, 0);

  const top = comment({ model: 'm', version: 'v1' });
  assert.equal(top.status, 0, top.stderr);
  assert.equal(JSON.parse(top.stdout).data, 'top');
  const lines = read('pr-comment.md').split('\n');
  assert.equal(lines[0], '<!-- ai-code-review:data v1');
  // Parsers of earlier comments take any "<!-- pr-review..." comment for their own head marker, and a
  // watcher looks for the signature near the start of the body.
  assert.doesNotMatch(read('pr-comment.md'), /<!--\s*(?:pr-review|lodestar-review)\b/i);
  assert.ok(lines[1].startsWith('AI Code Review, machine-readable:'), lines[1]);
  assert.equal(lines[3], '-->');
  assert.ok(!lines[2].includes('-->') && !lines[2].includes('--!>'), lines[2]);
  assert.deepEqual(JSON.parse(lines[2]), JSON.parse(read('review.json')));
  assert.deepEqual(lines.slice(4, 6), ['', '<details open>']);
  fs.writeFileSync(path.join(out, 'link-patterns.json'), JSON.stringify([{ pattern: '(?<!\\w)#\\d+', autoLinksTo: 'issue', safeReplacement: 'N' }]));
  const lint = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1'], workspace);
  assert.equal(lint.status, 0, lint.stdout);

  assert.equal(comment({ data: 'bottom' }).status, 0);
  const bottom = read('pr-comment.md');
  assert.ok(bottom.startsWith('<details open>') && bottom.endsWith('\n-->\n') && bottom.includes('\n\n<!-- ai-code-review:data v1\n'), bottom);
  assert.equal(comment({ data: 'none' }).status, 0);
  assert.ok(!read('pr-comment.md').includes('ai-code-review:data'));
  assert.match(JSON.parse(comment({ data: 'side' }).stderr).error, /--meta data must be "top", "bottom" or "none", not "side"/);
  assert.match(comment({ maxLength: 0 }).stderr, /--meta maxLength must be a positive whole number/);
  fs.rmSync(path.join(out, 'review.json'));
  assert.match(comment({}).stderr, /review\.json missing or not valid JSON: .* \(run tldr first, Step 8\)/);
});

test('pr-review-assemble comment leaves out curated sections, the design review first, to fit the host limit, and never the data', (context) => {
  const { out, tldr, comment, read } = assembleWorkspace(context, 'pr-review-limit-');
  for (const [file, size] of [['10-intent.md', 200], ['15-design.md', 3000], ['50-validation.md', 1500]]) {
    fs.writeFileSync(path.join(out, 'sections', file), `## Heading\n\n${'x'.repeat(size)}\n`);
  }
  assert.equal(tldr(reviewResult()).status, 0);
  let limit = Infinity;
  for (const omitted of [[], ['design'], ['design', 'validation'], ['design', 'validation', 'intent']]) {
    const result = comment(limit === Infinity ? {} : { maxLength: limit });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.omitted, omitted);
    const body = read('pr-comment.md');
    assert.ok(body.length <= limit && body.startsWith('<!-- ai-code-review:data v1') && body.includes('`A1`'), `${limit}: ${body.length}`);
    if (omitted.length) assert.match(body, new RegExp(`_Left out of this comment for the host's ${limit}-character limit: ${omitted.length > 1 ? 'Design Review, Finding Validation' : 'Design Review'}`));
    limit = body.length - 1;
  }
  const tooLong = comment({ maxLength: limit });
  assert.equal(tooLong.status, 1);
  assert.match(tooLong.stderr, /without the curated sections, over the host's limit .*shorten the summary or the Action Item descriptions in result\.json/);
  assert.equal(fs.existsSync(path.join(out, 'pr-comment.md')), false);
});

test('ado-rest and kusto-rest ask az for a token from the temporary directory with telemetry off', async (context) => {
  const childProcess = (await import('node:child_process')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { azToken } = await import('./rest-common.mjs');
  const calls = [];
  context.mock.method(childProcess, 'execSync', (command, options) => {
    calls.push({ command, options });
    if (command.includes('refused')) throw Object.assign(new Error('failed'), { stderr: "ERROR: Please run 'az login'" });
    return 'token\n';
  });
  syncBuiltinESMExports();
  try {
    assert.equal(azToken('https://cluster.example', 'a Kusto'), 'token');
    assert.throws(() => azToken('https://refused.example', 'an ADO'),
      { code: 3, message: /^could not get an ADO token via az \(resource https:\/\/refused\.example\)\. Run `az login`\. ERROR: Please run 'az login'$/ });
  } finally {
    context.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(calls[0].command, 'az account get-access-token --resource https://cluster.example --query accessToken -o tsv');
  for (const { options } of calls) {
    assert.equal(options.cwd, os.tmpdir());
    assert.equal(options.env.AZURE_CORE_COLLECT_TELEMETRY, 'false');
  }
});

test('pr-review-worktree builds a PR whose branch is gone from the --source-ref the provider names', (context) => {
  const { workspace, cleanup } = reviewWorkspace(context);
  const source = path.join(workspace, 'source');
  // GitHub keeps refs/pull/<n>/head after a merge deletes the branch, and for a fork PR whose branch
  // never was on origin.
  fixtureGit(source, 'update-ref', 'refs/pull/7/head', 'feature');
  fixtureGit(source, 'branch', '--quiet', '-D', 'feature');
  const setup = (extra) => run('pr-review-worktree.mjs',
    ['setup', '--repo-path', 'repo', '--repo', 'r', '--pr-id', '7', '--source', 'feature', '--target', 'main', ...extra], workspace);

  const gone = setup([]);
  assert.equal(gone.status, 2, gone.stdout);
  assert.match(gone.stderr, /--source-ref/);
  for (const bad of ['', '-upload-pack=x', 'pull/7/head:refs/heads/x', 'pull/../7', 'pull//7']) {
    const result = setup([`--source-ref=${bad}`]);
    assert.equal(result.status, 1, `${bad}: ${result.stderr}`);
    assert.match(result.stderr, /--source-ref must be a ref name/);
  }
  const missing = setup(['--source-ref', 'pull/8/head']);
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stderr, /refs\/pull\/8\/head' was not found on origin/);

  for (const ref of ['pull/7/head', 'refs/pull/7/head']) {
    const built = setup(['--source-ref', ref]);
    assert.equal(built.status, 0, built.stderr);
    const info = JSON.parse(built.stdout);
    assert.match(fs.readFileSync(path.join(info.worktree, 'sentinel.txt'), 'utf8'), /^pr-head-sentinel\r?\n$/);
    assert.equal(info.changedFiles, 1);
    assert.match(fs.readFileSync(info.diffFile, 'utf8'), /^\+\+\+ b\/sentinel\.txt$/m);
  }
  assert.equal(cleanup('7').removed, true);
});

test('pr-review-assemble init drops an earlier run\'s outputs and keeps this run\'s fetched inputs', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-init-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const out = path.join(workspace, 'pr-review', 'r', '1');
  fs.mkdirSync(path.join(out, 'sections'), { recursive: true });
  const stale = ['coding-standards.json', 'design-docs.json', 'review.md', 'pr-comment.md', 'comment-meta.json', 'link-patterns.json', 'result.json', 'review.json'];
  const fetched = ['raw-pr.json', 'raw-threads.json', 'threads-digest.md', 'diff.txt', 'changed-files.txt', 'worktree-config.json'];
  for (const file of [...stale, ...fetched, 'sections/05-tldr.md']) fs.writeFileSync(path.join(out, file), 'old');

  const result = run('pr-review-assemble.mjs', ['init', '--repo', 'r', '--pr-id', '1'], workspace);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).removed, stale);
  for (const file of stale) assert.equal(fs.existsSync(path.join(out, file)), false, file);
  for (const file of fetched) assert.equal(fs.existsSync(path.join(out, file)), true, file);
  assert.deepEqual(fs.readdirSync(path.join(out, 'sections')), []);

  const lint = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1'], workspace);
  assert.equal(lint.status, 1);
  assert.match(lint.stderr, /pr-comment\.md not found/);
});

test('pr-review-assemble comment leaves the parentheses out when no model is named', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-model-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const sections = path.join(workspace, 'pr-review', 'r', '1', 'sections');
  fs.mkdirSync(sections, { recursive: true });
  fs.writeFileSync(path.join(sections, '05-tldr.md'), '## TL;DR\n\n**Verdict: Approve**\n');
  fs.writeFileSync(path.join(sections, '10-intent.md'), '## Intent & Approach\n\nIntent body.\n');
  fs.writeFileSync(path.join(sections, '..', 'review.json'), '{}');
  const header = (meta) => {
    fs.writeFileSync(path.join(workspace, 'meta.json'), JSON.stringify(meta));
    const result = run('pr-review-assemble.mjs', ['comment', '--repo', 'r', '--pr-id', '1', '--meta', 'meta.json'], workspace);
    assert.equal(result.status, 0, result.stderr);
    return /^\*Generated by .*\*$/m.exec(fs.readFileSync(path.join(workspace, 'pr-review', 'r', '1', 'pr-comment.md'), 'utf8'))[0];
  };
  assert.equal(header({ model: 'Model X', version: 'v1' }), '*Generated by GitHub Copilot (Model X) | pr-review v1*');
  for (const model of [undefined, '', '  ']) {
    assert.equal(header({ model, version: 'v1' }), '*Generated by GitHub Copilot | pr-review v1*');
  }
});

test('pr-review-worktree resolve-paths reads reviewed-repo entries from the worktree and the rest as before', (context) => {
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-paths-')));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const write = (file, text = 'x') => {
    fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true });
    fs.writeFileSync(path.join(workspace, file), text);
  };
  for (const file of ['tk/skills/coding-standards/typescript.md', 'tk/skills/coding-standards/common.md',
    'repo/CONTRIBUTING.md', 'repo/docs/a.md', 'repo/docs/b.md', 'repo-other/x.md', 'shared/rules.md']) write(file);
  fixtureGit(path.join(workspace, 'repo'), 'init', '-q');
  fixtureGit(path.join(workspace, 'repo'), 'add', '.');
  fixtureGit(path.join(workspace, 'repo'), 'commit', '-q', '-m', 'base');
  write('repo/local.md');
  // The PR head: CONTRIBUTING.md edited, docs/a.md deleted, docs/c.md added.
  for (const file of ['leaf/CONTRIBUTING.md', 'leaf/docs/b.md', 'leaf/docs/c.md']) write(file, 'pr');
  const leaf = path.join(workspace, 'leaf');
  const wt = leaf.replace(/\\/g, '/');
  const resolvePaths = (cwd, repoPath, entries) => {
    fs.writeFileSync(path.join(workspace, 'entries.json'), JSON.stringify(entries));
    const result = run('pr-review-worktree.mjs', ['resolve-paths', '--repo-path', repoPath, '--worktree', leaf,
      '--toolkit-root', path.join(workspace, 'tk'), '--entries', path.join(workspace, 'entries.json')], cwd);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  const report = resolvePaths(workspace, 'repo/', ['{toolkit-root}/skills/coding-standards/*.md', './repo/CONTRIBUTING.md',
    'repo/CONTRIBUTING.md', 'repo\\docs\\*.md', 'repo/docs/a.md', 'repo/local.md', 'repo-other/x.md', 'shared/rules.md', 'repo/nope.md']);
  assert.deepEqual(report.resolved.map(({ path: p, listed, from }) => [p, listed, from]), [
    ['{toolkit-root}/skills/coding-standards/common.md', '{toolkit-root}/skills/coding-standards/common.md', 'toolkit'],
    ['{toolkit-root}/skills/coding-standards/typescript.md', '{toolkit-root}/skills/coding-standards/typescript.md', 'toolkit'],
    [`${wt}/CONTRIBUTING.md`, 'repo/CONTRIBUTING.md', 'worktree'],
    [`${wt}/docs/b.md`, 'repo/docs/b.md', 'worktree'],
    [`${wt}/docs/c.md`, 'repo/docs/c.md', 'worktree'],
    ['repo/local.md', 'repo/local.md', 'workspace'],
    ['repo-other/x.md', 'repo-other/x.md', 'workspace'],
    ['shared/rules.md', 'shared/rules.md', 'workspace'],
  ]);
  assert.deepEqual(report.missing, ['repo/docs/a.md', 'repo/nope.md']);

  const shapes = resolvePaths(workspace, path.join(workspace, 'repo'), ['rep*/CONTRIBUTING.md', 'repo/*/c.md',
    'repo/docs/../docs/b.md', 'repo/docs/../../shared/rules.md', path.join(workspace, 'repo', 'local.md')]);
  assert.deepEqual(shapes.resolved.map(({ path: p, listed, from }) => [p, listed, from]), [
    [`${wt}/CONTRIBUTING.md`, 'repo/CONTRIBUTING.md', 'worktree'],
    [`${wt}/docs/c.md`, 'repo/docs/c.md', 'worktree'],
    [`${wt}/docs/b.md`, 'repo/docs/b.md', 'worktree'],
    ['shared/rules.md', 'shared/rules.md', 'workspace'],
    ['repo/local.md', 'repo/local.md', 'workspace'],
  ]);

  assert.deepEqual(resolvePaths(workspace, 'repo', ['rep*/local.md']).resolved.map(({ path: p, from }) => [p, from]), [['repo/local.md', 'workspace']]);
  assert.deepEqual(resolvePaths(workspace, 'repo', [`${workspace}/repo/docs/../CONTRIBUTING.md`]).resolved.map(({ path: p, from }) => [p, from]),
    [[`${wt}/CONTRIBUTING.md`, 'worktree']]);
  assert.deepEqual(resolvePaths(workspace, 'repo', [`../${path.basename(workspace)}/repo/CONTRIBUTING.md`]).resolved.map(({ path: p, from }) => [p, from]),
    [[`${wt}/CONTRIBUTING.md`, 'worktree']]);

  // Without git evidence that the repo does not track a file, it is missing, not read from the workspace.
  write('plain/x.md');
  assert.deepEqual(resolvePaths(workspace, 'plain', ['plain/x.md']), { resolved: [], missing: ['plain/x.md'] });

  const self = resolvePaths(path.join(workspace, 'repo'), '.', ['./CONTRIBUTING.md', 'local.md']);
  assert.deepEqual(self.resolved.map(({ path: p, from }) => [p, from]), [[`${wt}/CONTRIBUTING.md`, 'worktree'], ['local.md', 'workspace']]);

  const relative = run('pr-review-worktree.mjs', ['resolve-paths', '--worktree', 'leaf', '--toolkit-root', 'tk', '--entries', 'entries.json'], workspace);
  assert.equal(relative.status, 1);
  assert.match(relative.stderr, /--worktree must be an existing absolute path/);
  fs.writeFileSync(path.join(workspace, 'entries.json'), '{"not": "a list"}');
  const invalid = run('pr-review-worktree.mjs', ['resolve-paths', '--worktree', leaf, '--toolkit-root', 'tk', '--entries', 'entries.json'], workspace);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--entries must be a JSON array of strings/);
});

test('pr-review-assemble lint flags relative links only outside inline code and fenced code blocks', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-rel-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const out = path.join(workspace, 'pr-review', 'r', '1');
  fs.mkdirSync(out, { recursive: true });
  const lint = (text, patterns = [{ pattern: '^never$', autoLinksTo: 'nothing', safeReplacement: 'anything' }]) => {
    fs.writeFileSync(path.join(out, 'pr-comment.md'), text.join('\n'));
    fs.writeFileSync(path.join(workspace, 'patterns.json'), JSON.stringify(patterns));
    const result = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1', '--patterns', 'patterns.json'], workspace);
    return { status: result.status, report: JSON.parse(result.stdout) };
  };
  const inCode = [
    'Reworded by hand before: `[text](path)` and ``[b](b.md) with a ` inside``.',
    '```md',
    '[c](c.md) in a backtick fence',
    '```',
    '~~~',
    '[d](d.md) in a tilde fence',
    '~~~',
    '````',
    '```',
    '[e](e.md) still in the fence: a shorter run does not close it',
    '````',
    'A span can wrap: `node run.mjs [w](w.md)',
    'continued` on the next line of its paragraph.',
    'An escaped backslash leaves the backtick live: \\\\`[x](x.md)`.',
    'Absolute targets pass: [f](https://example.com/f), [g](#g) and [h](mailto:h@example.com).',
  ];
  assert.deepEqual(lint(inCode), { status: 0, report: { clean: true, relativeLinks: [], autoLinks: [] } });

  const { status, report } = lint([
    ...inCode,
    '',
    'A link after a span is real: `x` [i](scripts/i.mjs)',
    '',
    'A lone backtick ` is literal when nothing closes it, so [j](j.md) is a link.',
    '',
    '[`code` as link text](k.md) is a link too.',
    'Escaped backticks are literal: \\`[m](m.md)\\`.',
    '- A list item with a lone ` backtick',
    '- [p](p.md): a span does not run into the next item `',
    '## A heading with a lone ` backtick',
    '[q](q.md) after the heading, with another `',
    '| a ` cell | [r](r.md) | another ` cell |',
    'A stray ` above a break',
    '***',
    '[s](s.md) below it, with a stray `',
    '1. An ordered item with a lone `',
    '2. [t](t.md) in the next item `',
    '',
    'Prose with a lone `',
    '> [u](u.md) in a quote `',
    '1. ```bash',
    '   [z](z.md) in a fence opened on a list item',
    '   ```',
    '[v](v.md) after that fence is prose',
    '- ```js',
    '  const unclosed = true;',
    '',
    '- [n](n.md) in the next item: the open fence ended with its item',
    '```',
    '[l](l.md) in a fence that never closes',
  ]);
  assert.equal(status, 3);
  assert.deepEqual(report.relativeLinks.map(({ line }) => line), [17, 19, 21, 22, 24, 26, 27, 30, 32, 35, 39, 43]);
  assert.equal(report.relativeLinks[3].text, 'Escaped backticks are literal: \\`[m](m.md)\\`.');

  // The auto-link check reads the same code-free text.
  const issue = [{ pattern: '(?<!\\w)#\\d+', autoLinksTo: 'issue', safeReplacement: '[N]' }];
  const autoLinks = lint(['Escaped backticks do not hide \\`#21\\`.', '', 'A wrapped span `x #22', 'y` hides it.'], issue).report.autoLinks;
  assert.deepEqual(autoLinks.map(({ lines }) => lines), [[1]]);
});

test('lint-links and pr-review-assemble lint find the same links outside code, from markdown-code.mjs', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-code-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const lines = [
    'An unclosed double run is literal: ``[a](missing-a.md)` and so is the single one.',
    '',
    '```x``` [b](missing-b.md) opens no fence: a backtick fence\'s info string holds no backtick,',
    '[c](missing-c.md) so this line is prose too.',
    '',
    '- ```js',
    '  const open = true;',
    '',
    '[d](missing-d.md) after the item: its unclosed fence ended with it.',
    '',
    '## A heading with a stray `',
    '[e](missing-e.md) on the next line is a new paragraph `',
    '',
    'A stray ` above a break',
    '***',
    '[f](missing-f.md) below it, with a stray `',
    '',
    'A setext title with a stray `',
    '===',
    '[g](missing-g.md) below it, with a stray `',
    '',
    '| a | b |',
    '| - | - |',
    '| `[h](missing-h.md) | x` |',
    '',
    'Prose with a stray `',
    '> [i](missing-i.md) in a quote that follows it `',
    '',
    '> A span in a quote `[j](nowhere-j.md)',
    '> wraps` onto the next quote line.',
    '',
    'Prose with a stray `',
    '<!-- an HTML comment starts a block -->',
    '[k](missing-k.md) `',
    '',
    'A span `[l](nowhere-l.md)',
    '<version>` wraps onto a line that starts with an inline tag.',
    '',
    '- ```js',
    '\tconst tab = "a ` in code, indented past the item\'s content by a tab";',
    '  ```',
    '[m](missing-m.md) after the closed fence `',
    '',
    '<pre>',
    'a lone ` in raw HTML',
    '</pre>',
    '[n](missing-n.md) after the HTML block `',
    '',
    '<!--',
    '```',
    '-->',
    '[o](missing-o.md) after a comment that holds a fence line',
    '',
    'A stray ` before [p](missing-p.md), on the line above an HTML block',
    '<details> `',
    '',
    'A span `[q](nowhere-q.md)',
    '<https://example.com>` wraps onto a line that starts with an autolink.',
    '',
    'A span `[r](nowhere-r.md)',
    '<!x>` wraps too: only <! and an uppercase letter starts an HTML block.',
  ];
  const expected = [[1, 'a'], [3, 'b'], [4, 'c'], [9, 'd'], [12, 'e'], [16, 'f'], [20, 'g'], [24, 'h'], [27, 'i'], [34, 'k'],
    [42, 'm'], [47, 'n'], [52, 'o'], [54, 'p']];

  const issues = [];
  const paths = [];
  function add(text, link, issue = false, rawPath) {
    const line = lines.push(text);
    if (link) expected.push([line, link]);
    if (issue) issues.push(line);
    if (rawPath) paths.push([line, rawPath]);
  }
  add('');
  add('Prose <!-- [s](missing-s.md) #21', 's', true);
  add('~~~');
  add('--> [fenced](fenced.md) #22');
  add('~~~');
  add('Prose <!-- [t](missing-t.md) #23', 't', true);
  add('');
  add('--> [u](missing-u.md) #24', 'u', true);
  add('Unclosed <!-- [v](missing-v.md) #25', 'v', true);
  add('## --> [w](missing-w.md) #26', 'w', true);
  add('| Left | Right |');
  add('| --- | --- |');
  add('| <!-- [x](missing-x.md) | #27 --> |', 'x', true);
  add('| <!-- #28 | [y](missing-y.md) |', 'y', true);
  add('| --> [z](missing-z.md) | right |', 'z');
  add('<!-- block #29 scripts/in-comment.mjs', null, false, 'scripts/in-comment.mjs');
  add('~~~');
  add('--> [suffix](missing-suffix.md) #30 <!-- #31 -->', 'suffix', true);
  add('A multiline inline <!-- #32');
  add('[hidden](hidden.md) --> [after](missing-after.md)', 'after');
  add('A wrapped `<!-- code');
  add('+');
  add('[example](example.md) #33 scripts/in-span.mjs`', null, false, 'scripts/in-span.mjs');
  add('```md');
  add('<!-- [literal](literal.md) #34 scripts/in-fence.mjs', null, false, 'scripts/in-fence.mjs');
  add('```');
  add('<!-- lint-links: allow a planned toolkit path -->');
  add('`scripts/planned.mjs`');
  add('<div title="<!--">[attr](missing-attr.md) #35</div> -->', 'attr', true);
  add('[safe](https://example.com "<!--") [title](missing-title.md) #36 -->', 'title', true);
  add('[safe](https://example.com/x<!--y) [untitled](missing-untitled.md) #40 -->', 'untitled', true);
  add('Text ](https://example.com/<!--) [hidden](missing.md) #41 -->');
  add('\\[escaped](https://example.com/<!--) [hidden](missing.md) #42 -->');
  add('`[` <!-- [ --> ](https://example.com/`) [in code](missing.md) #43`');
  add('[closed] ](https://example.com/<!--) [hidden](missing.md) #44 -->');
  add('| [ | ](https://example.com/<!--) [hidden](missing.md) #45 --> |');
  add('[previous block');
  add('');
  add('](https://example.com/<!--) [hidden](missing.md) #46 -->');
  add('[outer [inner] label](https://example.com/<!--) [nested](missing-nested.md) #47 -->', 'nested', true);
  for (const short of ['<!-->', '<!--->']) {
    add(`${short} [short](missing-short.md) #37`, 'short', true);
    add(`Inline ${short} [inline](missing-inline.md) #38`, 'inline', true);
  }
  add('<!-- unfinished block');
  add('');
  add('```');
  add('[still hidden](hidden.md) #39');
  const findings = expected.map(([line, name]) => [line, `missing-${name}.md`]);
  findings.push(...paths);
  findings.sort(([a], [b]) => a - b);
  const doc = path.join(workspace, 'doc.md');
  const out = path.join(workspace, 'pr-review', 'r', '1');
  fs.mkdirSync(out, { recursive: true });
  const issue = { pattern: '#\\d+', autoLinksTo: 'issue', safeReplacement: '[N]' };
  fs.writeFileSync(path.join(workspace, 'patterns.json'), JSON.stringify([issue]));
  for (const eol of ['\n', '\r\n', '\r']) {
    fs.writeFileSync(doc, lines.join(eol));
    const links = run('lint-links.mjs', [doc]);
    assert.equal(links.status, 1, links.stderr);
    assert.deepEqual(links.stdout.trim().split(/\r?\n/), findings.map(([line, target]) => `${doc}:${line}: ${target}`));

    fs.writeFileSync(path.join(out, 'pr-comment.md'), lines.join(eol));
    const lint = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1', '--patterns', 'patterns.json'], workspace);
    assert.equal(lint.status, 3, lint.stderr);
    assert.deepEqual(JSON.parse(lint.stdout), {
      clean: false,
      relativeLinks: expected.map(([line]) => ({ line, text: lines[line - 1].trim() })),
      autoLinks: [{ pattern: issue.pattern, autoLinksTo: 'issue', safe: '[N]', lines: issues }],
    });
  }
});

test('scanMarkdown gives each fenced line its opening fence, each fence its lines and info string, and each prose block its line range', async () => {
  const { scanMarkdown } = await import('./markdown-code.mjs');
  const lines = [
    'A span `a',
    'b` wraps, \\`c` is literal.',
    '<!-- a comment `x -->',
    '- ```js',
    '  code',
    '```',
    'still code: the unindented fence ended the item and opened a fence of its own',
  ];
  assert.deepEqual(scanMarkdown(lines), {
    prose: ['A span   ', '   wraps, \\`c` is literal.', ' '.repeat(lines[2].length), '', '', '', ''],
    fenceStart: [-1, -1, -1, 3, 3, 5, 5],
    blocks: [{ first: 0, last: 1 }, { first: 2, last: 2 }],
    fences: [{ start: 3, last: 4, info: 'js', closed: false }, { start: 5, last: 6, info: '', closed: false }],
  });
  // A quote takes in a lazy line and ends at a lone >; <pre> holds its blank line and ends at </pre>.
  const quotesAndHtml = scanMarkdown(['> a `x', 'lazy` b', '', '> c `y', '>', '> d` e', '<pre>', '', '`z', '</pre>', 'f`']);
  assert.deepEqual(quotesAndHtml.blocks, [{ first: 0, last: 1 }, { first: 3, last: 3 }, { first: 5, last: 5 }, { first: 6, last: 9 }, { first: 10, last: 10 }]);
  assert.deepEqual(quotesAndHtml.prose.slice(0, 6), ['> a   ', '      b', '', '> c `y', '>', '> d` e']);
  // A fence closes at a run of its own character at least as long; info is the raw rest of the opening line, trimmed.
  assert.deepEqual(scanMarkdown([
    '~~~bash',
    'echo a',
    '~~~',
    '````markdown',
    '```sh',
    'echo b',
    '```',
    '````',
    '```bash title=x\r',
    'echo c\r',
    '```\r',
    '- ```pwsh',
    '  Write-Output d',
    '',
    'after the item',
    '```sh',
    'echo e',
  ]).fences, [
    { start: 0, last: 2, info: 'bash', closed: true },
    { start: 3, last: 7, info: 'markdown', closed: true },
    { start: 8, last: 10, info: 'bash title=x', closed: true },
    { start: 11, last: 13, info: 'pwsh', closed: false },
    { start: 15, last: 16, info: 'sh', closed: false },
  ]);
});

test('lint-recipes reads shell fences with markdown-code.mjs', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-lint-recipes-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const lines = [
    '# Recipe',
    '',
    '```bash',
    'git --no-pager status',
    '```',
    '',
    '```bash',
    'git --no-pager log | head',
    '```',
    '',
    '```pwsh',
    'Write-Output one `',
    '  two',
    '```',
    '',
    '~~~bash',
    'echo one',
    'echo two',
    '~~~',
    '',
    '~~~pwsh',
    'Write-Output one',
    '```',
    'Write-Output two',
    '~~~',
    '',
    '````markdown',
    '```sh',
    'echo one',
    'echo two',
    '```',
    '````',
    '```pwsh',
    'Write-Output one',
    'Write-Output two',
    '```',
    '',
    '```text',
    '```sh',
    'echo one',
    'echo two',
    '```',
    '',
    '- ```pwsh',
    '  Write-Output one',
    '  Write-Output two',
    '  ```',
    '1. ```bash',
    '   echo one',
    '   echo two',
    '   ```',
    '',
    '- ```bash',
    '  echo one',
    '  echo two',
    '',
    'echo three ends the item and its fence',
    '',
    '<!-- lint-recipes: allow test -->',
    '```bash',
    'echo one',
    'echo two',
    '```',
    '<!-- lint-recipes: allow test -->',
    '- ```pwsh',
    '  Write-Output one',
    '  Write-Output two',
    '  ```',
    '<!-- lint-recipes: allow test -->',
    '',
    '```bash',
    'echo one',
    'echo two',
    '```',
    '',
    '```bash title=x',
    'echo one',
    'echo two',
    '```',
    '',
    '```PowerShell',
    'Write-Output one',
    'Write-Output two',
    '```',
    '',
    '```',
    'echo one',
    'echo two',
    '```',
    '',
    '<!--',
    '```bash',
    'echo one',
    'echo two',
    '```',
    '-->',
    '',
    '> ```bash',
    '> echo one',
    '> echo two',
    '> ```',
    '',
    '```sh',
    'echo one',
    'echo two',
  ];
  const github = path.join(workspace, '.github');
  const recipe = path.join(github, 'recipe.md');
  fs.mkdirSync(github);
  for (const eol of ['\n', '\r\n', '\r']) {
    fs.writeFileSync(recipe, lines.join(eol));
    const result = run('lint-recipes.mjs', [github]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const flagged = result.stdout.trim().split(/\r?\n/).map((out) => {
      assert.ok(out.startsWith(`${recipe}:`), out);
      const [, line, reason] = /^:(\d+): (.+?) -- /.exec(out.slice(recipe.length));
      return [Number(line), reason];
    });
    assert.deepEqual(flagged, [
      [7, 'inline shell with pipe / command chaining'],
      [16, 'multi-step inline shell (2 statements)'],
      [21, 'multi-step inline shell (2 statements)'],
      [33, 'multi-step inline shell (2 statements)'],
      [44, 'multi-step inline shell (2 statements)'],
      [48, 'multi-step inline shell (2 statements)'],
      // The fence its list item ended holds only its own lines.
      [53, 'multi-step inline shell (2 statements)'],
      [71, 'multi-step inline shell (2 statements)'],
      [76, 'multi-step inline shell (2 statements)'],
      [81, 'multi-step inline shell (2 statements)'],
      [103, 'multi-step inline shell (2 statements)'],
    ]);
  }

  const clean = path.join(workspace, 'clean', '.github');
  fs.mkdirSync(clean, { recursive: true });
  fs.writeFileSync(path.join(clean, 'recipe.md'), ['```bash', 'git --no-pager status', '```', '', '<!-- lint-recipes: allow test -->', '~~~pwsh', 'Write-Output one', 'Write-Output two', '~~~', ''].join('\n'));
  const cleanRun = run('lint-recipes.mjs', [clean]);
  assert.equal(cleanRun.status, 0, cleanRun.stdout + cleanRun.stderr);
  assert.equal(cleanRun.stdout, '');

  const missing = run('lint-recipes.mjs', [path.join(workspace, 'missing')]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /path not found/);
});

test('get-threads --digest keeps who said what, cuts an earlier AI Code Review to its TL;DR and Action Items, and leaves code alone', async (context) => {
  const { digestGithubThreads, digestAdoThreads, DIGEST_BODY_LIMIT } = await import('./rest-common.mjs');
  // The earlier review is the comment pr-review-assemble.mjs builds, so a change to its format shows here.
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-digest-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const sections = path.join(workspace, 'pr-review', 'r', '1', 'sections');
  fs.mkdirSync(sections, { recursive: true });
  fs.writeFileSync(path.join(sections, '..', 'result.json'), JSON.stringify(reviewResult({
    verdict: 'Approve with Comments',
    summary: 'Fine overall; the `parse<A>(x)` finding is not an Action Item.',
    actionItems: [{ severity: 'Medium', kinds: ['Bug'], path: 'a.mjs', startLine: 3, url: 'https://github.com/o/r/blob/abc/a.mjs#L3',
      description: 'the kept item.', source: 'logic', validation: 'confirmed' }],
    notActioned: [{ description: 'The `parse<A>(x)` finding', reason: 'out of scope, as the description says' }],
  })));
  assert.equal(run('pr-review-assemble.mjs', ['tldr', '--repo', 'r', '--pr-id', '1'], workspace).status, 0);
  fs.writeFileSync(path.join(sections, '10-intent.md'), '## Intent & Approach\n\nIntent the digest drops.\n');
  fs.writeFileSync(path.join(sections, '50-validation.md'), '## Finding Validation\n\nValidation the digest drops.\n');
  fs.writeFileSync(path.join(workspace, 'meta.json'), JSON.stringify({ model: 'm', version: 'v9' }));
  const assembled = run('pr-review-assemble.mjs', ['comment', '--repo', 'r', '--pr-id', '1', '--meta', 'meta.json'], workspace);
  assert.equal(assembled.status, 0, assembled.stderr);
  const aiReview = fs.readFileSync(path.join(workspace, 'pr-review', 'r', '1', 'pr-comment.md'), 'utf8').replace(/\n/g, '\r\n');
  const reply = ['The footer defect is already fixed. Use `parse<A>(value)`, not `parse<B>(value)`; `[x](y.md)` stays.', '',
    '```md', '## AI Code Review', '', '', '<details>', '```', '', '    return "<strong>[v](v.md)</strong>";', '', '> ```html', '> <b>[q](q.md)</b>', '> ```'].join('\n');
  const user = (login, type = 'User') => ({ login, type });
  const digest = digestGithubThreads({
    issueComments: [
      { user: user('ci[bot]', 'Bot'), created_at: '2026-01-01T09:00:00Z', body: 'x'.repeat(DIGEST_BODY_LIMIT + 5) },
      // Another tool's heading without this tool's verdict and Action Items: compacted like any comment.
      { user: user('other'), created_at: '2026-01-01T08:00:00Z', body: `## AI Code Review\n\n${'y'.repeat(DIGEST_BODY_LIMIT)}` },
    ],
    reviewComments: [
      { id: 2, in_reply_to_id: 1, user: user('author'), created_at: '2026-01-01T11:00:00Z', path: 'a.mjs', line: 3, body: reply },
      { id: 1, user: user('Copilot', 'Bot'), created_at: '2026-01-01T10:00:00Z', path: 'a.mjs', line: 3, body: 'See [the doc](https://x.test/d_(1)).' },
      { id: 3, user: user('author'), created_at: '2026-01-01T12:00:00Z', path: 'b.md', subject_type: 'file', body: aiReview },
      // Two replies on an outdated line whose first comment was deleted.
      { id: 6, in_reply_to_id: 4, user: user('peer'), created_at: '2026-01-01T12:40:00Z', path: 'c.mjs', original_line: 9, body: 'Second reply.' },
      { id: 5, in_reply_to_id: 4, user: user('author'), created_at: '2026-01-01T12:30:00Z', path: 'c.mjs', original_line: 9, body: 'First reply.' },
    ],
    reviews: [
      { user: user('author'), state: 'COMMENTED', body: '', submitted_at: '2026-01-01T10:30:00Z' },
      { user: user('peer'), state: 'APPROVED', body: '', submitted_at: '2026-01-01T13:00:00Z' },
      { user: user('peer'), state: 'COMMENTED', submitted_at: '2026-01-01T14:00:00Z',
        body: `Before<!-- ${'x'.repeat(DIGEST_BODY_LIMIT)} --> after \`<!-- inline -->\`.\n\n~~~html\n<!-- fenced -->\n~~~` },
    ],
  });
  const has = (block) => assert.ok(digest.includes(block), `missing:\n${block}\n--- in:\n${digest}`);
  has(['## Reviews', '', '- peer, APPROVED, 2026-01-01 13:00', '- peer, COMMENTED, 2026-01-01 14:00:',
    '  Before after `<!-- inline -->`.', '', '  ~~~html', '  <!-- fenced -->', '  ~~~', '', '## File comment threads'].join('\n'));
  has(['- a.mjs:3', '  - Copilot (bot), 2026-01-01 10:00:', '    See the doc.', '  - author, 2026-01-01 11:00:', `    ${reply.split('\n')[0]}`, '',
    '    ```md', '    ## AI Code Review', '', '', '    <details>', '    ```', '', '        return "<strong>[v](v.md)</strong>";', '', '    > ```html', '    > <b>[q](q.md)</b>', '    > ```'].join('\n'));
  has(['- b.md (file comment)', '  - author, 2026-01-01 12:00:', '    Earlier AI Code Review (GitHub Copilot (m) | pr-review v9), verdict: Approve with Comments.',
    '    TL;DR: Fine overall; the `parse<A>(x)` finding is not an Action Item.', '    Action Items:', '',
    '    1 item for author response (tags per tags.md — Severity -> Kind -> Confidence):', '',
    '    - [ ] **[Medium]** **[Bug]** `A1` a.mjs#L3 -- the kept item.', '',
    '    **Not Action Items** (no change asked in this PR):', '', '    - The `parse<A>(x)` finding -- out of scope, as the description says',
    '- c.mjs:9 (outdated)', '  - author, 2026-01-01 12:30:', '    First reply.', '  - peer, 2026-01-01 12:40:', '    Second reply.', '', '## Conversation'].join('\n'));
  has(`- other, 2026-01-01 08:00:\n  ## AI Code Review\n\n  ${'y'.repeat(DIGEST_BODY_LIMIT - 19)} [cut: 19 more characters in raw-threads.json]`);
  assert.doesNotMatch(digest, /https:|drops|<summary|\r/);
  assert.match(digest, /- ci\[bot\] \(bot\), 2026-01-01 09:00:\n {2}x{2000} \[cut: 5 more characters in raw-threads\.json\]\n$/);

  const ado = digestAdoThreads([
    { id: 1, status: 'active', threadContext: { filePath: '/src/a.cs', rightFileStart: { line: 7 } }, comments: [
      { author: { displayName: 'Reviewer', id: 'g1' }, publishedDate: '2026-01-02T08:00:00Z', commentType: 'text', content: 'Null here.' },
      { author: { displayName: 'Author' }, publishedDate: '2026-01-02T09:00:00Z', commentType: 'text', content: 'Fixed.' },
    ] },
    { id: 2, status: 'active', comments: [{ author: { displayName: 'Project Collection Build Service' }, commentType: 'system', content: 'Policy passed.' }] },
    { id: 3, isDeleted: true, comments: [{ author: { displayName: 'Gone' }, commentType: 'text', content: 'deleted' }] },
    // An older server: numeric comment types (3 = system), and a comment on a deleted line.
    { id: 4, status: 'fixed', threadContext: { filePath: '/src/b.cs', leftFileStart: { line: 2 } }, comments: [
      { author: { displayName: 'Build' }, commentType: 3, content: 'Old system note.' },
      { author: { displayName: 'Reviewer', id: 'g1' }, publishedDate: '2026-01-02T10:00:00Z', commentType: 1, content: 'Removed line.' },
    ] },
  ]);
  assert.match(ado, /## Threads\n\n- \/src\/a\.cs:7, status active\n {2}- Reviewer \(id g1\), 2026-01-02 08:00:\n {4}Null here\.\n {2}- Author, 2026-01-02 09:00:\n {4}Fixed\.\n- \/src\/b\.cs:2, status fixed\n {2}- Reviewer \(id g1\), 2026-01-02 10:00:\n {4}Removed line\.\n$/);

  for (const [name, args] of [
    ['github-rest.mjs', ['get-pr', '--owner', 'o', '--repo', 'r', '--pr-id', '1', '--digest', 'd.md']],
    ['ado-rest.mjs', ['get-pr', '--org', 'o', '--project', 'p', '--repo-guid', 'g', '--pr-id', '1', '--digest', 'd.md']],
  ]) {
    const result = run(name, args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--digest applies only to get-threads/);
  }
});

const shippedProvider = (name) => fileURLToPath(new URL(`../.github/skills/pr-review/providers/${name}.md`, import.meta.url));

test('pr-review-assemble patterns reads the shipped providers\' auto-link tables into the file the gate uses', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-patterns-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const expected = {
    github: ['(?<!\\w)#\\d+', '@[A-Za-z0-9-]+', '\\b[0-9a-f]{7,40}\\b', 'GH-\\d+'],
    ado: ['(?<!\\w)#\\d+'],
  };
  for (const [name, patterns] of Object.entries(expected)) {
    const result = run('pr-review-assemble.mjs', ['patterns', '--repo', name, '--pr-id', '1', '--provider', shippedProvider(name)], workspace);
    assert.equal(result.status, 0, result.stderr);
    const file = path.join(workspace, 'pr-review', name, '1', 'link-patterns.json');
    assert.equal(JSON.parse(result.stdout).patternsFile, file);
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(rows.map((row) => row.pattern), patterns);
    for (const row of rows) assert.ok(row.autoLinksTo && row.safeReplacement, JSON.stringify(row));
  }
  const github = JSON.parse(fs.readFileSync(path.join(workspace, 'pr-review', 'github', '1', 'link-patterns.json'), 'utf8'));
  assert.equal(github[1].autoLinksTo, 'User or team mention (sends a notification)');
  assert.match(github[2].safeReplacement, /quote as inline code `` `abc1234` ``$/);

  // The file the patterns command wrote drives the gate unchanged.
  fs.writeFileSync(path.join(workspace, 'pr-review', 'github', '1', 'pr-comment.md'), [
    'Bare #12 here.',
    'Ask @octocat.',
    'Commit deadbeef1 here.',
    'See GH-7.',
    'Safe: `#12`, `deadbeef1`, o/r#12 and [abc1234](https://github.com/o/r/commit/abc1234).',
  ].join('\n'));
  const lint = run('pr-review-assemble.mjs', ['lint', '--repo', 'github', '--pr-id', '1', '--patterns', 'pr-review/github/1/link-patterns.json'], workspace);
  assert.equal(lint.status, 3, lint.stderr);
  assert.deepEqual(JSON.parse(lint.stdout).autoLinks.map(({ pattern, lines }) => [pattern, lines]), [
    ['(?<!\\w)#\\d+', [1]], ['@[A-Za-z0-9-]+', [2]], ['\\b[0-9a-f]{7,40}\\b', [3]], ['GH-\\d+', [4]],
  ]);
});

test('pr-review-assemble patterns fails closed on a provider table it cannot read, and lint on a missing, empty or broken patterns file', (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-patterns-'));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const header = '| Pattern (regex) | Auto-links to | Safe replacement |\n| --- | :-- | --- |';
  const provider = (body) => `# Provider\n\n## autoLinkForbiddenPatterns\n\nIntro.\n\n${body}\n\nNotes.\n\n## postComment\n\n${header}\n| \`later\` | x | y |\n`;
  const patterns = (text) => {
    fs.writeFileSync(path.join(workspace, 'provider.md'), text);
    fs.rmSync(path.join(workspace, 'pr-review'), { recursive: true, force: true });
    const result = run('pr-review-assemble.mjs', ['patterns', '--repo', 'r', '--pr-id', '1', '--provider', 'provider.md'], workspace);
    const file = path.join(workspace, 'pr-review', 'r', '1', 'link-patterns.json');
    return { ...result, rows: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
  };

  // A table it can read: an escaped pipe, a note after the code span, a longer backtick run, a code span
  // in a comment, CRLF line ends, after a commented-out table whose retired row must not count.
  const retired = `<!--\n${header}\n| \`retired\` | x | y |\n-->`;
  const good = patterns(provider(`${retired}\n${header}\n| \`a\\|b\` (alternation) | A or B | \`[a]\` |\n| \`\` \`x\` \`\` | code | text \\| more |\n| <!-- \`retired\` --> \`live\` | c | d |`).replace(/\n/g, '\r\n'));
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(good.rows, [
    { pattern: 'a|b', autoLinksTo: 'A or B', safeReplacement: '`[a]`' },
    { pattern: '`x`', autoLinksTo: 'code', safeReplacement: 'text | more' },
    { pattern: 'live', autoLinksTo: 'c', safeReplacement: 'd' },
  ]);

  for (const [text, error] of [
    ['# Provider\n\n## postComment\n\nNone.\n', /no "## autoLinkForbiddenPatterns" section/],
    [provider('No table here.'), /section has no table/],
    [provider(`\`\`\`\n${header}\n| \`x\` | y | z |\n\`\`\``), /section has no table/],
    [provider(retired), /section has no table/],
    [provider('').replace('## autoLinkForbiddenPatterns', '<!-- ## autoLinkForbiddenPatterns -->'), /no "## autoLinkForbiddenPatterns" section/],
    [provider(header), /line 7: the table has no rows/],
    [provider('| Regex | Auto-links to | Safe replacement |\n| --- | --- | --- |\n| `x` | y | z |'), /line 7: the table needs the columns Pattern, Auto-links to, Safe replacement/],
    [provider(`${header}\n| \`x\` | y | z |\n| \`a|b\` | y | z |`), /line 10: 4 cells, not 3/],
    [provider(`${header}\n| \`x\` | y | z |\n\`w\` | y | z`), /line 10: the table must end with a blank line/],
    [provider(`${header}\n| \`x\` | y | z |\n\`w\``), /line 10: the table must end with a blank line/],
    [provider(`${header}\n| a+ | y | z |`), /line 9: the Pattern cell has no code span/],
    [provider(`${header}\n| \`(\` | y | z |`), /line 9: Invalid regular expression/],
    [provider(`${header}\n| \`x\` | y |  |`), /line 9: an empty Auto-links to or Safe replacement cell/],
  ]) {
    const result = patterns(text);
    assert.equal(result.status, 1, `${text}\n${result.stdout}`);
    assert.match(JSON.parse(result.stderr).error, error);
    assert.match(result.stderr, /refusing to build the auto-link gate/);
    assert.equal(result.rows, null);
  }
  assert.match(JSON.parse(patterns('').stderr).error, /no "## autoLinkForbiddenPatterns" section/);
  assert.match(run('pr-review-assemble.mjs', ['patterns', '--repo', 'r', '--pr-id', '1'], workspace).stderr, /--provider <provider file> is required/);
  assert.match(run('pr-review-assemble.mjs', ['patterns', '--repo', 'r', '--pr-id', '1', '--provider', 'missing.md'], workspace).stderr, /missing\.md: ENOENT/);

  // A failed run also removes an earlier run's file, so the gate cannot read it.
  fs.writeFileSync(path.join(workspace, 'provider.md'), provider('No table here.'));
  fs.mkdirSync(path.join(workspace, 'pr-review', 'r', '1'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'pr-review', 'r', '1', 'link-patterns.json'), '[]');
  assert.equal(run('pr-review-assemble.mjs', ['patterns', '--repo', 'r', '--pr-id', '1', '--provider', 'provider.md'], workspace).status, 1);
  assert.equal(fs.existsSync(path.join(workspace, 'pr-review', 'r', '1', 'link-patterns.json')), false);

  fs.writeFileSync(path.join(workspace, 'pr-review', 'r', '1', 'pr-comment.md'), 'Text.\n');
  for (const entry of [{ pattern: '(' }, { autoLinksTo: 'x' }]) {
    fs.writeFileSync(path.join(workspace, 'patterns.json'), JSON.stringify([entry]));
    const lint = run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1', '--patterns', 'patterns.json'], workspace);
    assert.equal(lint.status, 1, lint.stdout);
    assert.match(lint.stderr, /is not a usable regex/);
  }

  // Without --patterns, lint reads this run's link-patterns.json, and refuses it missing or empty.
  const ownFile = path.join(workspace, 'pr-review', 'r', '1', 'link-patterns.json');
  const lintOwn = () => run('pr-review-assemble.mjs', ['lint', '--repo', 'r', '--pr-id', '1'], workspace);
  const missing = lintOwn();
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(JSON.parse(missing.stderr).error, /missing, not a JSON array or empty: pr-review[\\/]r[\\/]1[\\/]link-patterns\.json/);
  fs.writeFileSync(ownFile, '[]');
  assert.equal(lintOwn().status, 1);
  fs.writeFileSync(ownFile, JSON.stringify([{ pattern: 'Text', autoLinksTo: 'x', safeReplacement: 'y' }]));
  assert.deepEqual(JSON.parse(lintOwn().stdout).autoLinks.map(({ lines }) => lines), [[1]]);
});

test('feature-branch branches from the fetched target without an upstream and stops on changes, an existing branch or a failed fetch', (context) => {
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'feature-branch-')));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const source = path.join(workspace, 'source');
  const repo = path.join(workspace, 'repo');
  fs.mkdirSync(source);
  fixtureGit(source, 'init', '--quiet');
  fixtureGit(source, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const commit = (dir, file, text) => {
    fs.writeFileSync(path.join(dir, file), text);
    fixtureGit(dir, 'add', '--all');
    fixtureGit(dir, 'commit', '--quiet', '-m', file);
    return fixtureGit(dir, 'rev-parse', 'HEAD').trim();
  };
  commit(source, 'README.md', 'base\n');
  fixtureGit(source, 'branch', 'release');
  // A single-branch clone has no refspec for release, and its main falls behind the source below.
  fixtureGit(workspace, 'clone', '--quiet', '--single-branch', '--branch', 'main', source, 'repo');
  // The script's own git calls must check files out as the fixture commits them.
  fixtureGit(repo, 'config', 'core.autocrlf', 'false');
  const ahead = commit(source, 'ahead.txt', 'ahead\n');
  const branch = (...args) => {
    const result = run('feature-branch.mjs', ['--repo-path', 'repo', ...args], workspace);
    return { status: result.status, stderr: result.stderr, json: result.stdout ? JSON.parse(result.stdout) : null };
  };
  const currentBranch = () => fixtureGit(repo, 'symbolic-ref', '--short', 'HEAD').trim();
  const resolves = (ref) => spawnSync(process.platform === 'win32' ? 'git.exe' : 'git',
    ['-C', repo, 'rev-parse', '--verify', '--quiet', ref], { windowsHide: true, stdio: 'ignore' }).status === 0;
  const hasBranch = (name) => resolves(`refs/heads/${name}`);

  fs.writeFileSync(path.join(repo, 'README.md'), 'edited\n');
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'untracked\n');
  const dirty = branch('--target', 'main', '--branch', 'work/1');
  assert.equal(dirty.status, 3, dirty.stderr);
  assert.equal(dirty.json.status, 'dirty');
  assert.equal(dirty.json.current, 'main');
  assert.deepEqual(dirty.json.changes, [' M README.md', '?? notes.txt']);
  assert.equal(hasBranch('work/1'), false);
  fixtureGit(repo, 'checkout', '--quiet', '--', 'README.md');
  fs.rmSync(path.join(repo, 'notes.txt'));

  const created = branch('--target', 'main', '--branch', 'work/1');
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(created.json, { status: 'created', branch: 'work/1', target: 'main', base: ahead, head: ahead });
  assert.equal(currentBranch(), 'work/1');
  assert.equal(resolves('work/1@{upstream}'), false);
  const own = commit(repo, 'item.txt', 'item\n');

  for (const from of ['work/1', 'main']) {
    if (from === 'main') fixtureGit(repo, 'switch', '--quiet', 'main');
    const exists = branch('--target', 'main', '--branch', 'work/1');
    assert.equal(exists.status, 4, exists.stderr);
    const { message, ...rest } = exists.json;
    assert.deepEqual(rest, { status: 'exists', branch: 'work/1', current: from, head: own });
    assert.match(message, /--resume/);
  }
  // Resuming neither fetches nor moves the branch: it keeps its commits and its base.
  commit(source, 'later.txt', 'later\n');
  const resumed = branch('--target', 'main', '--branch', 'work/1', '--resume');
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(resumed.json, { status: 'resumed', branch: 'work/1', head: own, switched: true, changes: [] });
  assert.equal(currentBranch(), 'work/1');
  assert.equal(fixtureGit(repo, 'rev-parse', 'refs/remotes/origin/main').trim(), ahead);
  // On the branch, uncommitted edits are the resumed change's own: nothing is switched, so no stop.
  fs.writeFileSync(path.join(repo, 'README.md'), 'half done\n');
  // Without --resume the existing branch is the reason to stop, not the edits on it.
  const notResumed = branch('--target', 'main', '--branch', 'work/1');
  assert.equal(notResumed.status, 4, notResumed.stderr);
  assert.equal(notResumed.json.status, 'exists');
  const onBranch = branch('--target', 'main', '--branch', 'work/1', '--resume');
  assert.equal(onBranch.status, 0, onBranch.stderr);
  assert.deepEqual(onBranch.json, { status: 'resumed', branch: 'work/1', head: own, switched: false, changes: [' M README.md'] });
  // From anywhere else (here a detached HEAD) the switch would carry the same edits along.
  fixtureGit(repo, 'switch', '--quiet', '--detach', 'main');
  const carried = branch('--target', 'main', '--branch', 'work/1', '--resume');
  assert.equal(carried.status, 3, carried.stderr);
  assert.equal(carried.json.current, null);
  assert.deepEqual(carried.json.changes, [' M README.md']);
  fixtureGit(repo, 'checkout', '--quiet', '--', 'README.md');
  assert.deepEqual(branch('--target', 'main', '--branch', 'work/1', '--resume').json, { status: 'resumed', branch: 'work/1', head: own, switched: true, changes: [] });

  const release = branch('--target', 'release', '--branch', 'work/2', '--resume');
  assert.equal(release.status, 0, release.stderr);
  assert.equal(release.json.status, 'created');
  assert.equal(release.json.base, fixtureGit(source, 'rev-parse', 'release').trim());
  assert.equal(currentBranch(), 'work/2');

  const failed = branch('--target', 'missing', '--branch', 'work/3');
  assert.equal(failed.status, 5, failed.stderr);
  assert.equal(failed.json.status, 'fetch-failed');
  assert.match(failed.json.message, /missing/);
  assert.equal(hasBranch('work/3'), false);
  assert.equal(currentBranch(), 'work/2');
  // A valid ref name that git refuses as a branch fails at the switch, after the fetch.
  const refused = branch('--target', 'main', '--branch', 'HEAD');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /^feature-branch: .*HEAD/);
  assert.equal(currentBranch(), 'work/2');

  for (const [args, pattern] of [
    [['--branch', 'work/4'], /--target <branch> is required/],
    [['--target', 'main', '--branch', 'main'], /--branch must differ from --target/],
    [['--target', 'main', '--branch', 'bad..name'], /--branch is not a valid branch name/],
    [['--target', 'main', '--branch=-x'], /--branch is not a valid branch name/],
    [['--target', 'main', '--branch', 'work/4', 'extra'], /Unexpected argument 'extra'/],
  ]) {
    const result = branch(...args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /^feature-branch: /);
    assert.match(result.stderr, pattern);
  }
  const outside = run('feature-branch.mjs', ['--target', 'main', '--branch', 'work/4'], workspace);
  assert.equal(outside.status, 1, outside.stdout);
  assert.match(outside.stderr, /^feature-branch: /);
});
