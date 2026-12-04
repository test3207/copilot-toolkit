import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const preflight = fileURLToPath(new URL('./preflight.mjs', import.meta.url));
const sentinel = 'TOOLKIT_PREFLIGHT_TEST_SENTINEL';

function runPreflight(context, { version = '24.0.0', withoutParseArgs = false, args, responses, env = {} }) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-preflight-test-'));
  context.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const preload = path.join(temporary, 'simulated-node.cjs');
  const log = path.join(temporary, 'calls.jsonl');
  fs.writeFileSync(preload, `
Object.defineProperty(process.versions, 'node', { value: '${version}' });
Object.defineProperty(process, 'version', { value: 'v${version}' });
const fs = require('node:fs');
const responses = ${JSON.stringify(responses)};
require('node:child_process').execSync = (command, { env, ...options } = {}) => {
  const recorded = env ? { ...options, env: { AZURE_CORE_COLLECT_TELEMETRY: env.AZURE_CORE_COLLECT_TELEMETRY, ${sentinel}: env.${sentinel} } } : options;
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ command, options: recorded }) + '\\n');
  if (!Object.hasOwn(responses, command)) throw new Error('Unexpected external CLI: ' + command);
  if (responses[command] === null) throw Object.assign(new Error('Command failed: ' + command), { stderr: 'fixture failure' });
  return responses[command];
};
${withoutParseArgs ? "delete require('node:util').parseArgs;" : ''}
require('node:module').syncBuiltinESMExports();
`);
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(NODE_OPTIONS$|GH_|GITHUB_)/i.test(key)));
  const result = spawnSync(process.execPath, ['--require', preload, preflight, ...args], {
    cwd: temporary, env: { ...inherited, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000, windowsHide: true,
  });
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  return { result, calls };
}

// 16.20.2 also loses util.parseArgs, as on a Node too old to have it: preflight must still report.
for (const [version, accepted, withoutParseArgs] of [['16.20.2', false, true], ['18.20.8', false], ['22.0.0', false], ['24.0.0', true]]) {
  test(`simulated Node ${version} preflight preserves the report and exit contract with stubbed CLIs`, context => {
    const { result } = runPreflight(context, {
      version,
      withoutParseArgs,
      args: withoutParseArgs ? ['--platform=github'] : ['--platform', 'github'],
      responses: {
        'git --version': 'git version 2.29.0',
        'gh --version': 'gh version fixture',
        'gh auth status': 'fixture authenticated',
      },
    });
    assert.ifError(result.error);
    assert.equal(result.stderr, '');
    const report = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(report), ['platform', 'deps', 'access', 'blocking', 'remediation']);
    assert.equal(report.platform, 'github');
    assert.deepEqual(report.deps, {
      node: { present: true, version: `v${version}`, ok: accepted },
      git: { present: true, ok: true, version: 'git version 2.29.0' },
      githubToken: false,
      gh: { present: true, authed: true },
    });
    assert.deepEqual(report.access, { recommended: 'cli', reasons: ['gh authenticated'] });
    assert.deepEqual(report.blocking, accepted ? [] : ['node']);
    assert.equal(result.status, accepted ? 0 : 2, result.stdout);
    if (accepted) {
      assert.deepEqual(report.remediation, []);
    } else {
      assert.equal(report.remediation.length, 1);
      assert.equal(report.remediation[0].dep, 'node');
      assert.equal(report.remediation[0].why, `Node v${version} is too old (need >= 24).`);
      assert.match(report.remediation[0].fix, /Node\.js 24\+.*supported LTS.*24 LTS.*https:\/\/nodejs\.org/);
    }
  });
}

test('ado preflight probes az from the temporary directory with telemetry off', context => {
  const { result, calls } = runPreflight(context, {
    args: ['--platform', 'ado'],
    responses: {
      'git --version': 'git version 2.29.0',
      'az version': '{"azure-cli": "fixture"}',
      'az account show -o json': JSON.stringify({ user: { name: 'fixture-user' }, tenantId: 'fixture-tenant' }),
    },
    env: { AZURE_CORE_COLLECT_TELEMETRY: 'true', [sentinel]: 'kept' },
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  assert.deepEqual(calls.map(call => call.command), ['git --version', 'az version', 'az account show -o json']);
  const [git, ...az] = calls;
  for (const call of az) {
    assert.equal(call.options.cwd, os.tmpdir(), call.command);
    assert.equal(call.options.env.AZURE_CORE_COLLECT_TELEMETRY, 'false', call.command);
    assert.equal(call.options.env[sentinel], 'kept', call.command);
  }
  assert.equal(Object.hasOwn(git.options, 'cwd'), false);
  assert.equal(Object.hasOwn(git.options, 'env'), false);
  const report = JSON.parse(result.stdout);
  assert.equal(report.platform, 'ado');
  assert.deepEqual(report.deps.az, { present: true, signedIn: true, account: 'fixture-user', tenantId: 'fixture-tenant' });
  assert.deepEqual(report.blocking, []);
  assert.equal(result.status, 0, result.stdout);
});

test('ado preflight blocks on a missing az after probing it from the temporary directory', context => {
  const { result, calls } = runPreflight(context, {
    args: ['--platform', 'ado'],
    responses: { 'git --version': 'git version 2.29.0', 'az version': null },
    env: { AZURE_CORE_COLLECT_TELEMETRY: 'true', [sentinel]: 'kept' },
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  assert.deepEqual(calls.map(call => call.command), ['git --version', 'az version']);
  assert.equal(calls[1].options.cwd, os.tmpdir());
  assert.equal(calls[1].options.env.AZURE_CORE_COLLECT_TELEMETRY, 'false');
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.deps.az, { present: false, signedIn: false });
  assert.ok(report.blocking.includes('az'), JSON.stringify(report.blocking));
  assert.equal(result.status, 2, result.stdout);
});