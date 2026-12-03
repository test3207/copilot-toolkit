import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));

function run(name, args) {
  const result = spawnSync(process.execPath, [script(name), ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000, windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

test('derive-repo-context accepts a review input naming the same repository in any spelling', () => {
  for (const [remote, input] of [
    ['https://github.com/Owner/Repo.git', 'https://github.com/owner/repo/pull/7?tab=files'],
    ['git@github.com:owner/repo.git', 'https://github.com/OWNER/Repo/pull/7'],
    ['https://org@dev.azure.com/org/My%20Project/_git/repo', 'https://org.visualstudio.com/DefaultCollection/My Project/_git/Repo/pullrequest/5'],
    ['https://github.com/owner/repo', '42'],
    ['https://github.com/owner/repo', ''],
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
    ['https://example.com/team/repo.git', 'https://github.com/team/repo/pull/1', { platform: 'github', owner: 'team', repoName: 'repo' }],
  ]) {
    const result = run('derive-repo-context.mjs', [remote, input]);
    assert.equal(result.status, 3, `${remote} ${input}`);
    const output = JSON.parse(result.stdout);
    assert.equal(output.mismatch, true);
    assert.deepEqual(output.inputRepo, inputRepo);
    assert.match(output.message, /registry entry/);
  }
});
