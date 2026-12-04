import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import jsonc from './vendor/jsonc-parser/lib/umd/main.js';
import { stageBuild, snapshotInputs } from '../scripts/build.mjs';
import { initialize, prepareSettings, diagnostics, probeInvocation } from './init.mjs';
import { validatePackage, validateActiveRuntime, validateVendor, activateRuntime, hash, identity, payloadPaths } from './runtime.mjs';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const diagnose = () => ({ tools: [], warnings: [] });

test('rollback documentation hands off by target capability before editor verification', () => {
  const handbook = fs.readFileSync(path.join(sourceRoot, 'INSTALL.md'), 'utf8');
  const rollback = handbook.split(/### Rolling back to a previous tag\r?\n/)[1]?.split(/\r?\n---/)[0];
  assert.ok(rollback, 'Rollback section exists');
  assert.match(rollback, /\[Build and Init\]\(#build-and-init\)/);
  assert.match(rollback, /Source checkout[^\n]*scripts\/build\.mjs[^\n]*install\/init\.mjs/);
  assert.match(rollback, /node \.copilot-toolkit\/install\/init\.mjs --build/);
  assert.match(rollback, /Built package[^\n]*\n[^\n]*`node \.copilot-toolkit\/install\/init\.mjs`/);
  assert.match(rollback, /Historical source-only[\s\S]*target tag's own setup/);
  assert.match(rollback, /remove or disable[\s\S]*newer[\s\S]*build\/skills/);
  assert.match(rollback, /Preserve unrelated[\s\S]*false/);
  assert.match(rollback, /Reload VS Code[\s\S]*selected[\s\S]*runtime/);
  assert.ok(rollback.indexOf('checkout vX.Y.Z-previous') < rollback.indexOf('install/init.mjs --build'));
  assert.ok(rollback.indexOf('install/init.mjs --build') < rollback.indexOf('Reload VS Code'));
});

test('settings documentation uses shared init instead of additive discovery migration', () => {
  const snippet = fs.readFileSync(path.join(sourceRoot, 'install/settings-snippet.jsonc'), 'utf8');
  const readme = fs.readFileSync(path.join(sourceRoot, 'README.md'), 'utf8');
  assert.match(snippet, /Reference only/);
  assert.match(snippet, /shared init[\s\S]*INSTALL\.md#build-and-init/);
  assert.match(snippet, /unrelated[\s\S]*false/);
  assert.match(snippet, /old toolkit source[\s\S]*built entries/);
  assert.doesNotMatch(snippet, /Add these entries|Merge these keys|alongside your existing entries/);
  assert.doesNotMatch(readme, /copy-paste settings snippet/);
  assert.match(readme, /shared init[\s\S]*INSTALL\.md#build-and-init/);
  assert.match(readme, /\[.*install\/settings-snippet\.jsonc.*\]\(install\/settings-snippet\.jsonc\)/);
});

async function fixture(context) {
  const consumerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit init space \u6d4b\u8bd5 '));
  context.after(() => fs.rmSync(consumerRoot, { recursive: true, force: true }));
  const candidate = await stageBuild({ sourceRoot, stagingParent: consumerRoot });
  const mount = path.join(consumerRoot, '.copilot-toolkit');
  fs.renameSync(candidate.root, mount);
  return { consumerRoot, mount, diagnose };
}

test('optional local ignore permits ordinary init without changing package identity', async context => {
  const options = await fixture(context);
  const manifest = validatePackage(options.mount);
  const ignore = path.join(options.mount, 'build/.gitignore');
  assert.deepEqual(fs.readFileSync(ignore), Buffer.from('*\n'));
  assert.deepEqual(validateActiveRuntime(options.mount), manifest);
  fs.rmSync(ignore);
  assert.equal((await initialize(options)).ready, true);
  assert.deepEqual(validatePackage(options.mount), manifest);
  assert.deepEqual(validateActiveRuntime(options.mount), manifest);
  assert.equal(fs.existsSync(ignore), false);
});

for (const invalid of ['wrong bytes', 'directory', 'symlink', 'hardlink', 'unreadable', 'extra file', 'missing payload']) {
  test(`optional local ignore still rejects ${invalid} before init writes`, async context => {
    const options = await fixture(context);
    const ignore = path.join(options.mount, 'build/.gitignore');
    fs.rmSync(ignore);
    if (invalid === 'wrong bytes') fs.writeFileSync(ignore, '*\r\n');
    if (invalid === 'directory') fs.mkdirSync(ignore);
    if (invalid === 'symlink') {
      const target = path.join(options.consumerRoot, 'ignore-target');
      fs.mkdirSync(target);
      fs.symlinkSync(target, ignore, process.platform === 'win32' ? 'junction' : 'dir');
    }
    if (invalid === 'hardlink') {
      const target = path.join(options.consumerRoot, 'ignore-target');
      fs.writeFileSync(target, '*\n');
      fs.linkSync(target, ignore);
    }
    if (invalid === 'unreadable') {
      fs.writeFileSync(ignore, '*\n');
      const read = fs.readFileSync;
      context.mock.method(fs, 'readFileSync', (target, ...args) => {
        if (target === ignore) throw new Error('Injected unreadable ignore');
        return read(target, ...args);
      });
    }
    if (invalid === 'extra file') fs.writeFileSync(path.join(options.mount, 'build/extra.txt'), 'extra');
    if (invalid === 'missing payload') fs.rmSync(path.join(options.mount, 'build/scripts/parse-input.mjs'));
    assert.throws(() => validatePackage(options.mount));
    assert.throws(() => validateActiveRuntime(options.mount));
    await assert.rejects(initialize(options));
    assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode')), false);
  });
}

test('minimal consumer initializes without source or npm and is byte-idempotent', async context => {
  const options = await fixture(context);
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  const result = await initialize(options);
  assert.equal(result.ready, true);
  const before = fs.readFileSync(settings);
  assert.equal(JSON.parse(before)['chat.agentSkillsLocations']['.copilot-toolkit/build/skills'], true);
  await initialize(options);
  assert.deepEqual(fs.readFileSync(settings), before);
  assert.equal(fs.existsSync(path.join(options.mount, 'scripts')), false);
  assert.equal(fs.existsSync(path.join(options.mount, 'node_modules')), false);
});

test('JSONC missing maps preserve compact property bytes', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  const maps = ['chat.agentSkillsLocations', 'chat.agentFilesLocations'];
  const directories = ['skills', 'agents'];
  for (const value of ['{ "compact": [1,  2], "enabled" : false }', '[1,  { "keep" : true }]', 'false']) {
    for (const count of [0, 1, 2]) {
      for (const multiline of [false, true]) {
        const property = `"unrelated" : ${value}`;
        const entries = maps.slice(0, count).map((key, index) =>
          `"${key}" : { ".copilot-toolkit/.github/${directories[index]}" : false, "custom" : false }`);
        entries.push(property);
        const original = multiline ? `\uFEFF{\r\n\t// keep\r\n\t${entries.join(',\r\n\t')},\r\n}\r\n` : `{${entries.join(',')}}`;
        fs.writeFileSync(settings, original);
        const prepared = prepareSettings(options.consumerRoot, options.mount);
        const output = prepared.after.toString();
        assert.ok(output.includes(property), output);
        const errors = [];
        const parsed = jsonc.parse(output.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
        assert.deepEqual(errors, []);
        for (const [index, key] of maps.entries()) {
          assert.equal(parsed[key][`.copilot-toolkit/build/${directories[index]}`], index >= count);
          if (index < count) assert.ok(output.includes('"custom" : false'));
        }
        if (multiline) {
          assert.ok(output.startsWith('\uFEFF{\r\n\t// keep\r\n\t'));
          assert.doesNotMatch(output, /(?<!\r)\n/);
        }
        prepared.write();
        assert.deepEqual(prepareSettings(options.consumerRoot, options.mount).after, prepared.after);
      }
    }
  }
  fs.mkdirSync(path.join(options.mount, '.vscode'));
  const original = '{"chat.agentSkillsLocations" : { ".github/skills" : true, "custom" : [1,  2] }}';
  fs.writeFileSync(path.join(options.mount, '.vscode/settings.json'), original);
  const prepared = prepareSettings(options.mount, options.mount);
  assert.ok(prepared.after.toString().includes('".github/skills" : false, "custom" : [1,  2]'));
  assert.equal(jsonc.parse(prepared.after.toString())['chat.agentSkillsLocations']['build/skills'], true);
  prepared.write();
  assert.deepEqual(prepareSettings(options.mount, options.mount).after, prepared.after);
});

test('JSONC preserves BOM, CRLF, comments, unknown keys and disabled toolkit entries', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  fs.writeFileSync(settings, '\uFEFF{\r\n\t// keep this comment\r\n\t"other": {"secret": "not logged"},\r\n\t"chat.agentSkillsLocations": {".copilot-toolkit/.github/skills": false, "custom": true,},\r\n}\r\n');
  await initialize(options);
  const text = fs.readFileSync(settings, 'utf8');
  assert.ok(text.startsWith('\uFEFF'));
  assert.ok(text.includes('\r\n\t// keep this comment'));
  assert.ok(text.includes('"other": {"secret": "not logged"}'));
  assert.ok(text.includes('"custom": true'));
  assert.match(text, /"\.copilot-toolkit\/build\/skills": false/);
  assert.doesNotMatch(text, /"\.copilot-toolkit\/\.github\/skills"/);
  await initialize(options);
  assert.equal(fs.readFileSync(settings, 'utf8'), text);
});

test('JSONC preserves the adjacent consumer comment with and without legacy migration', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  for (const discovery of ['.copilot-toolkit/build/skills', '.copilot-toolkit/build/.github/skills', '.copilot-toolkit/.github/skills']) {
    const original = '{\r\n  "chat.agentSkillsLocations": {\r\n' +
      `    "${discovery}": false,\r\n` +
      '    // consumer discovery must survive\r\n    "custom": true,\r\n  },\r\n' +
      '  "chat.agentFilesLocations": {".copilot-toolkit/build/agents": true}\r\n}\r\n';
    fs.writeFileSync(settings, original);
    const prepared = prepareSettings(options.consumerRoot, options.mount);
    assert.equal(prepared.after.toString(), original.replace(discovery, '.copilot-toolkit/build/skills'));
    prepared.write();
    assert.deepEqual(prepareSettings(options.consumerRoot, options.mount).after, prepared.after);
  }
});

test('init retires toolkit prompt discovery and keeps consumer prompt locations', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  for (const [prompts, expected] of [
    ['{".copilot-toolkit/build/.github/prompts": true, ".copilot-toolkit/.github/prompts": false}', undefined],
    ['{\n    ".copilot-toolkit/build/.github/prompts": true\n  }', undefined],
    ['{".copilot-toolkit/build/.github/prompts": false, "custom/prompts": true}', { 'custom/prompts': true }],
    ['{"custom/prompts": true}', { 'custom/prompts': true }],
  ]) {
    fs.writeFileSync(settings, `{\n  // keep\n  "chat.promptFilesLocations": ${prompts},\n  "other": 1\n}\n`);
    const prepared = prepareSettings(options.consumerRoot, options.mount);
    const output = prepared.after.toString();
    const parsed = jsonc.parse(output);
    assert.deepEqual(parsed['chat.promptFilesLocations'], expected);
    assert.equal(parsed.other, 1);
    assert.ok(output.includes('// keep'));
    if (!expected) assert.ok(output.startsWith('{\n  // keep\n  "other": 1'), output);
    if (!prompts.includes('.copilot-toolkit')) assert.ok(output.includes(prompts));
    prepared.write();
    assert.deepEqual(prepareSettings(options.consumerRoot, options.mount).after, prepared.after);
  }
});

test('JSONC duplicate migration preserves comment tokens and first, middle, last separators', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  function comments(text) {
    const scanner = jsonc.createScanner(text);
    const result = [];
    for (let token = scanner.scan(); token !== jsonc.SyntaxKind.EOF; token = scanner.scan()) {
      if ([jsonc.SyntaxKind.LineCommentTrivia, jsonc.SyntaxKind.BlockCommentTrivia].includes(token)) {
        result.push(text.slice(scanner.getTokenOffset(), scanner.getTokenOffset() + scanner.getTokenLength()));
      }
    }
    return result;
  }
  for (const position of [0, 1, 2]) {
    for (const trailing of ['', ',']) {
      for (const enabled of [true, false]) {
        for (const existing of ['.copilot-toolkit/build/skills', '.copilot-toolkit/build/.github/skills', './.copilot-toolkit/.github/skills']) {
          const entries = [`    "${existing}": ${enabled}`, '    // custom leading\n    "custom": {"unchanged": true}'];
          entries.splice(position, 0, `    // legacy leading\n    ".copilot-toolkit/.github/skills" /* key */ : /* value */ ${enabled} /* tail */`);
          const original = '\uFEFF{\n  "chat.agentSkillsLocations": {\n' + entries.join(',\n') + trailing + '\n    // closing\n  },\n' +
            '  "chat.agentFilesLocations": {".copilot-toolkit/build/agents": true}\n}\n';
          const input = enabled ? original : original.replaceAll('\n', '\r\n');
          fs.writeFileSync(settings, input);
          const prepared = prepareSettings(options.consumerRoot, options.mount);
          const output = prepared.after.toString();
          const errors = [];
          const parsed = jsonc.parse(output.slice(1), errors, { allowTrailingComma: true });
          assert.deepEqual(errors, [], `position=${position}, trailing=${trailing}, existing=${existing}`);
          assert.deepEqual(parsed['chat.agentSkillsLocations'], {
            '.copilot-toolkit/build/skills': enabled, custom: { unchanged: true },
          });
          assert.equal(output[0], '\uFEFF');
          assert.deepEqual(comments(output), comments(input));
          assert.ok(output.includes('"custom": {"unchanged": true}'));
          if (!enabled) assert.doesNotMatch(output, /(?<!\r)\n/);
          prepared.write();
          assert.deepEqual(prepareSettings(options.consumerRoot, options.mount).after, prepared.after);
        }
      }
    }
  }
});

test('malformed or ambiguous settings do not change the active package', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  for (const text of ['{', '{"chat.agentSkillsLocations": []}', '{"chat.agentSkillsLocations": {}, "chat.agentSkillsLocations": {}}',
    '{"chat.agentSkillsLocations": {".copilot-toolkit/.github/skills": false, ".copilot-toolkit/build/.github/skills": true}}',
    '{"chat.agentSkillsLocations": {".copilot-toolkit/.github/skills": false, ".copilot-toolkit/build/skills": true}}',
    '{"chat.agentSkillsLocations": {".copilot-toolkit/build/.github/skills": false, ".copilot-toolkit/build/skills": true}}']) {
    fs.writeFileSync(path.join(options.consumerRoot, '.vscode/settings.json'), text);
    await assert.rejects(initialize(options));
    assert.equal(fs.readFileSync(path.join(options.consumerRoot, '.vscode/settings.json'), 'utf8'), text);
    validatePackage(options.mount);
  }
});

test('self-hosting disables source discovery without disabling the built runtime on repeat', async context => {
  const options = await fixture(context);
  const prepared = prepareSettings(options.mount, options.mount);
  prepared.write();
  const value = JSON.parse(prepared.after);
  assert.equal(value['chat.agentSkillsLocations']['.github/skills'], false);
  assert.equal(value['chat.agentSkillsLocations']['build/skills'], true);
  assert.equal((await initialize({ ...options, consumerRoot: options.mount })).ready, true);
  assert.deepEqual(prepareSettings(options.mount, options.mount).after, prepared.after);
});

test('init migrates legacy build/.github discovery to the plugin layout and is idempotent', async context => {
  const options = await fixture(context);
  for (const [consumerRoot, original, expected] of [
    [options.consumerRoot,
      '{\n  // keep\n  "chat.agentSkillsLocations": {".copilot-toolkit/build/.github/skills": true, "custom": true},\n' +
      '  "chat.agentFilesLocations": {".copilot-toolkit/build/.github/agents": false}\n}\n',
      { 'chat.agentSkillsLocations': { '.copilot-toolkit/build/skills': true, custom: true },
        'chat.agentFilesLocations': { '.copilot-toolkit/build/agents': false } }],
    [options.mount,
      '{\n  // keep\n  "chat.agentSkillsLocations": {".github/skills": false, "build/.github/skills": true},\n' +
      '  "chat.agentFilesLocations": {".github/agents": false, "build/.github/agents": true}\n}\n',
      { 'chat.agentSkillsLocations': { '.github/skills': false, 'build/skills': true },
        'chat.agentFilesLocations': { '.github/agents': false, 'build/agents': true } }],
  ]) {
    const settings = path.join(consumerRoot, '.vscode/settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, original);
    assert.equal((await initialize({ ...options, consumerRoot })).ready, true);
    const migrated = fs.readFileSync(settings, 'utf8');
    const errors = [];
    assert.deepEqual(jsonc.parse(migrated, errors, { allowTrailingComma: true }), expected, migrated);
    assert.deepEqual(errors, []);
    assert.ok(migrated.startsWith('{\n  // keep\n'), migrated);
    assert.doesNotMatch(migrated, /build\/\.github/);
    await initialize({ ...options, consumerRoot });
    assert.equal(fs.readFileSync(settings, 'utf8'), migrated);
  }
});

test('a consumer directly inside the toolkit mount is rejected without any writes', async context => {
  const options = await fixture(context);
  const consumerRoot = path.join(options.mount, 'install');
  const before = fs.readdirSync(options.mount, { recursive: true }).sort();
  assert.throws(() => prepareSettings(consumerRoot, options.mount), /Toolkit mount must be inside the consumer root/);
  await assert.rejects(initialize({ ...options, consumerRoot }), /Toolkit mount must be inside the consumer root/);
  assert.equal(fs.existsSync(path.join(consumerRoot, '.vscode')), false);
  assert.deepEqual(fs.readdirSync(options.mount, { recursive: true }).sort(), before);
});

test('unsupported nested toolkit mount is rejected before ordinary init or build writes', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, 'nested'));
  const mount = path.join(options.consumerRoot, 'nested/toolkit');
  fs.renameSync(options.mount, mount);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  fs.writeFileSync(path.join(options.consumerRoot, '.vscode/settings.json'), '{"unrelated": false}\n');
  const snapshot = () => fs.readdirSync(options.consumerRoot, { recursive: true }).sort().map(relative => {
    const target = path.join(options.consumerRoot, relative);
    return [relative, fs.statSync(target).isFile() ? hash(fs.readFileSync(target)) : null];
  });
  const legalMounts = /Toolkit mount must be the consumer root itself or its direct \.copilot-toolkit child/;
  for (const conventionalPresent of [false, true]) {
    if (conventionalPresent) {
      const candidate = await stageBuild({ sourceRoot, stagingParent: options.consumerRoot });
      fs.renameSync(candidate.root, options.mount);
      const helper = 'scripts/parse-input.mjs';
      const target = path.join(options.mount, 'build', helper);
      fs.appendFileSync(target, '\n');
      const manifest = candidate.manifest;
      manifest.inputs.find(entry => entry.path === helper).sha256 = hash(fs.readFileSync(target));
      manifest.payload.find(entry => entry.path === `build/${helper}`).sha256 = hash(fs.readFileSync(target));
      manifest.inputsHash = identity(manifest.inputs);
      manifest.payloadHash = identity(manifest.payload);
      fs.writeFileSync(path.join(options.mount, 'build/provenance.json'), JSON.stringify(manifest));
      assert.notEqual(validatePackage(options.mount).inputsHash, validatePackage(mount).inputsHash);
    }
    const before = snapshot();
    assert.throws(() => prepareSettings(options.consumerRoot, mount), legalMounts);
    for (const build of [false, true]) {
      const stages = [];
      await assert.rejects(initialize({ ...options, mount, build, fault: stage => stages.push(stage) }), legalMounts);
      assert.deepEqual(stages, []);
      const result = spawnSync(process.execPath, [path.join(mount, 'install/init.mjs'), ...(build ? ['--build'] : [])], {
        cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: '' },
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, legalMounts);
      assert.deepEqual(snapshot(), before);
    }
  }
});

for (const name of ['toolkit', '.copilot-toolkit-other', '.copilot-toolkit2', '.COPILOT-TOOLKIT']) {
  test(`init mount boundary for direct child ${name}`, async context => {
    const options = await fixture(context);
    const mount = path.join(options.consumerRoot, name);
    fs.renameSync(options.mount, mount);
    if (name === '.COPILOT-TOOLKIT' && process.platform === 'win32') {
      assert.equal((await initialize({ ...options, mount, consumerRoot: options.consumerRoot.toUpperCase() })).ready, true);
      return;
    }
    const before = fs.readdirSync(options.consumerRoot, { recursive: true }).sort();
    for (const build of [false, true]) {
      await assert.rejects(initialize({ ...options, mount, build }), /consumer root itself or its direct \.copilot-toolkit child/);
      assert.deepEqual(fs.readdirSync(options.consumerRoot, { recursive: true }).sort(), before);
    }
  });
}

test('conventional mount path normalization keeps consumer ownership and link guards', async context => {
  const options = await fixture(context);
  const mount = `${options.mount}${path.sep}..${path.sep}.copilot-toolkit`;
  assert.equal((await initialize({ ...options, mount })).ready, true);
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  const before = fs.readFileSync(settings);
  const alias = path.join(options.consumerRoot, 'alias');
  fs.symlinkSync(options.mount, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(initialize({ ...options, mount: alias }), /Linked/);
  assert.deepEqual(fs.readFileSync(settings), before);
});

test('actual packaged CLI initializes from a different cwd without source, checkout or external dependencies', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, 'unrelated cwd'));
  fs.mkdirSync(path.join(options.consumerRoot, '.github'));
  const instructions = path.join(options.consumerRoot, '.github/copilot-instructions.md');
  fs.writeFileSync(instructions, 'Consumer-owned instructions\r\n');
  const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs'), '--consumer-root', options.consumerRoot], {
    cwd: path.join(options.consumerRoot, 'unrelated cwd'), timeout: 22000, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: '', GH_TOKEN: '', GITHUB_TOKEN: '' },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Ready\./);
  assert.match(result.stdout, /unavailable on PATH/);
  assert.equal(fs.readFileSync(instructions, 'utf8'), 'Consumer-owned instructions\r\n');
  assert.equal(fs.existsSync(path.join(options.consumerRoot, 'unrelated cwd/.vscode')), false);
  const review = spawnSync(process.execPath, [path.join(options.mount, 'build/scripts/pr-review-config.mjs'), 'resolve'], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(review.status, 0, review.stderr);
  assert.equal(fs.existsSync(path.join(options.mount, 'build/.github/pr-review.local')), false);
  assert.equal(fs.existsSync(path.join(options.consumerRoot, '.github/pr-review.local/config.json')), true);
  validatePackage(options.mount);
});

test('package tampering and usage errors fail without wiring settings', async context => {
  const options = await fixture(context);
  const cli = path.join(options.mount, 'install/init.mjs');
  const run = args => spawnSync(process.execPath, [cli, ...args], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const args of [['--unknown'], ['--consumer-root'], ['--build', '--build']]) {
    assert.equal(run(args).status, 2);
  }
  fs.appendFileSync(path.join(options.mount, 'build/scripts/parse-input.mjs'), '\nchanged\n');
  const failed = run([]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /not ready.*Previous runtime available: false/);
  assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode/settings.json')), false);
});

for (const shadow of ['install/vendor/jsonc-parser.js', 'install/vendor/jsonc-parser/lib/umd/impl/parser']) {
  test(`owned vendor rejects executable shadow ${shadow} before packaged CLI loads parser`, async context => {
    const options = await fixture(context);
    const marker = path.join(options.consumerRoot, 'parser-marker');
    const genuine = shadow.endsWith('.js') ? './jsonc-parser/lib/umd/main.js' : './parser.js';
    const before = validatePackage(options.mount);
    fs.writeFileSync(path.join(options.mount, shadow),
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed'); module.exports = require('${genuine}');\n`);
    const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs')], {
      cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: '' },
    });
    assert.equal(fs.existsSync(marker), false, result.stderr);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Unexpected vendor/);
    assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode')), false);
    assert.throws(() => validatePackage(options.mount), /Unexpected vendor/);
    assert.deepEqual(validateActiveRuntime(options.mount), before);
    for (const entry of before.payload) assert.equal(hash(fs.readFileSync(path.join(options.mount, entry.path))), entry.sha256);
  });
}

test('owned vendor preload checks the actual prepareSettings module instead of its mount argument', async context => {
  const options = await fixture(context);
  const other = await fixture(context);
  const marker = path.join(options.consumerRoot, 'parser-marker');
  const shadow = path.join(options.mount, 'install/vendor/jsonc-parser/lib/umd/impl/parser');
  fs.writeFileSync(shadow, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed'); module.exports = require('./parser.js');\n`);
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
    `const { prepareSettings } = await import(${JSON.stringify(pathToFileURL(path.join(options.mount, 'install/init.mjs')).href)}); prepareSettings(${JSON.stringify(other.consumerRoot)}, ${JSON.stringify(other.mount)});`], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: '' },
  });
  assert.equal(fs.existsSync(marker), false, result.stderr);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Unexpected vendor/);
  assert.equal(fs.existsSync(path.join(other.consumerRoot, '.vscode')), false);
  assert.ok(prepareSettings(options.consumerRoot, options.mount).after.length > 0);
  await assert.rejects(initialize(options), /Unexpected vendor/);
});

test('owned vendor closes files, intermediate directories and links without whitelisting other source', async context => {
  const options = await fixture(context);
  const vendor = path.join(options.mount, 'install/vendor');
  const before = validatePackage(options.mount);
  fs.writeFileSync(path.join(options.mount, 'install/authoring.txt'), 'unrelated authoring bytes');
  assert.deepEqual(validatePackage(options.mount), before);
  const cases = [
    ['file', 'package.json'], ['file', 'jsonc-parser/lib/umd/package.json'],
    ['file', 'jsonc-parser/lib/umd/main'], ['directory', 'unused'],
    ['directory', 'jsonc-parser/lib/umd/impl/parser'],
    ['missing', 'jsonc-parser/lib/umd/main.js'], ['directory', 'jsonc-parser/lib/umd/main.js'],
    ['hardlink', 'jsonc-parser/lib/umd/impl/parser.js'],
    ...['', 'jsonc-parser', 'jsonc-parser/lib', 'jsonc-parser/lib/umd', 'jsonc-parser/lib/umd/impl']
      .flatMap(relative => [['link', relative], ['file', relative]]),
  ];
  for (const [index, [kind, relative]] of cases.entries()) {
    fs.rmSync(vendor, { recursive: true, force: true });
    fs.cpSync(path.join(sourceRoot, 'install/vendor'), vendor, { recursive: true });
    const target = path.join(vendor, relative);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true });
    if (kind === 'file') fs.writeFileSync(target, '{}');
    if (kind === 'directory') fs.mkdirSync(target);
    if (kind === 'link' || kind === 'hardlink') {
      const outside = path.join(options.consumerRoot, `vendor-target-${index}`);
      if (kind === 'link') {
        fs.mkdirSync(outside);
        fs.symlinkSync(outside, target, process.platform === 'win32' ? 'junction' : 'dir');
      } else {
        fs.writeFileSync(outside, fs.readFileSync(path.join(sourceRoot, 'install/vendor', relative)));
        fs.linkSync(outside, target);
      }
    }
    assert.throws(() => validateVendor(options.mount), `${kind}: ${relative}`);
    assert.throws(() => validatePackage(options.mount), `${kind}: ${relative}`);
    assert.deepEqual(validateActiveRuntime(options.mount), before);
    const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs')], {
      cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: '' },
    });
    assert.equal(result.status, 1, `${kind}: ${relative}: ${result.stderr}`);
    assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode')), false);
  }
  assert.equal(fs.readFileSync(path.join(options.mount, 'install/authoring.txt'), 'utf8'), 'unrelated authoring bytes');
});

test('owned vendor rejects native POSIX special file nodes before reading', {
  skip: process.platform === 'win32' ? 'Native POSIX FIFO creation unavailable on Windows' : false,
}, async context => {
  const options = await fixture(context);
  for (const relative of ['install/vendor/jsonc-parser/lib/umd/main.js', 'install/vendor/jsonc-parser/lib/umd/impl']) {
    const target = path.join(options.mount, relative);
    fs.rmSync(target, { recursive: true });
    const result = spawnSync('mkfifo', [target], { timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(result.status, 0, result.stderr);
    assert.throws(() => validateVendor(options.mount), /Non-regular|Non-directory/);
    fs.rmSync(target);
    fs.cpSync(path.join(sourceRoot, relative), target, { recursive: true });
  }
});

test('ordinary init still rejects modified declared vendor bytes before execution', async context => {
  const options = await fixture(context);
  const marker = path.join(options.consumerRoot, 'parser-marker');
  const before = validateActiveRuntime(options.mount);
  fs.appendFileSync(path.join(options.mount, 'install/vendor/jsonc-parser/lib/umd/main.js'),
    `\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');\n`);
  validateVendor(options.mount);
  const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs')], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: '' },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Altered package file/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode')), false);
  assert.deepEqual(validateActiveRuntime(options.mount), before);
});

test('missing vendored dependency fails explicitly before parser execution or discovery writes', async context => {
  const options = await fixture(context);
  fs.rmSync(path.join(options.mount, 'install/vendor/jsonc-parser/lib/umd/main.js'));
  const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs')], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Init failed; this attempt is not ready/);
  assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode/settings.json')), false);
});

test('a settings failure after replacement restores original bytes and package', async context => {
  const options = await fixture(context);
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const target = path.join(options.consumerRoot, '.vscode/settings.json');
  const original = Buffer.from('{\n  // preserve\n  "unrelated": 1\n}\n');
  fs.writeFileSync(target, original);
  const prepared = prepareSettings(options.consumerRoot, options.mount);
  const settings = { ...prepared, write() { prepared.write(); throw new Error('Failure after replacement'); } };
  assert.throws(() => activateRuntime({ mount: options.mount, settings }), /Activation failed/);
  assert.deepEqual(fs.readFileSync(target), original);
  validatePackage(options.mount);
});

for (const rollback of [false, true]) {
  test(`POSIX settings mode stays private during ${rollback ? 'post-write rollback' : 'successful replacement'}`, {
    skip: process.platform === 'win32' ? 'POSIX permission modes unavailable on Windows' : false,
  }, async context => {
    const options = await fixture(context);
    fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
    const target = path.join(options.consumerRoot, '.vscode/settings.json');
    const original = Buffer.from('{"unrelated": true}\n');
    fs.writeFileSync(target, original, { mode: 0o600 });
    fs.chmodSync(target, 0o600);
    if ((fs.statSync(target).mode & 0o777) !== 0o600) {
      context.skip('Filesystem does not support POSIX permission modes');
      return;
    }
    const previousUmask = process.umask(0o022);
    try {
      const publishedModes = [];
      const rename = fs.renameSync;
      context.mock.method(fs, 'renameSync', (from, to) => {
        if (to === target) publishedModes.push(fs.statSync(from).mode & 0o777);
        return rename(from, to);
      });
      const prepared = prepareSettings(options.consumerRoot, options.mount);
      if (rollback) {
        const settings = { ...prepared, write() { prepared.write(); throw new Error('Failure after replacement'); } };
        assert.throws(() => activateRuntime({ mount: options.mount, settings }), /Activation failed/);
        assert.deepEqual(fs.readFileSync(target), original);
      } else {
        prepared.write();
        assert.deepEqual(fs.readFileSync(target), prepared.after);
      }
      assert.deepEqual(publishedModes, rollback ? [0o600, 0o600] : [0o600]);
      assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    } finally {
      process.umask(previousUmask);
    }
  });
}

test('linked consumer rejection reports assessed previous runtime availability', async context => {
  const options = await fixture(context);
  const linked = path.join(options.consumerRoot, 'linked-consumer');
  fs.symlinkSync(options.consumerRoot, linked, process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  const settings = path.join(options.consumerRoot, '.vscode/settings.json');
  fs.writeFileSync(settings, '{"unchanged": true}\n');
  for (const state of ['valid', 'invalid', 'absent']) {
    const helper = path.join(options.mount, 'build/scripts/parse-input.mjs');
    if (state === 'invalid') fs.appendFileSync(helper, '\n');
    if (state === 'absent') fs.rmSync(path.join(options.mount, 'build'), { recursive: true });
    const before = state === 'absent' ? null : fs.readFileSync(helper);
    const result = spawnSync(process.execPath, [path.join(options.mount, 'install/init.mjs'), '--consumer-root', linked], {
      cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: '' },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`Previous runtime available: ${state === 'valid'}\\. .*Linked`));
    await assert.rejects(initialize({ ...options, consumerRoot: linked }), error => {
      assert.match(error.message, /Linked/);
      assert.equal(error.previousRuntimeAvailable, state === 'valid');
      return true;
    });
    assert.equal(fs.readFileSync(settings, 'utf8'), '{"unchanged": true}\n');
    if (before) assert.deepEqual(fs.readFileSync(helper), before);
    else assert.equal(fs.existsSync(path.join(options.mount, 'build')), false);
  }
});

test('linked mount stays unassessed without runtime probing and CLI reports unknown', async context => {
  const options = await fixture(context);
  const linked = path.join(options.consumerRoot, 'linked-mount');
  fs.symlinkSync(options.mount, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, ['--preserve-symlinks-main', path.join(linked, 'install/init.mjs'),
    '--consumer-root', options.consumerRoot], {
    cwd: options.consumerRoot, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: '' },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Previous runtime available: unknown\. .*Linked/);
  const reads = context.mock.method(fs, 'readFileSync', () => { throw new Error('Unsafe mount was read'); });
  const listings = context.mock.method(fs, 'readdirSync', () => { throw new Error('Unsafe mount was listed'); });
  await assert.rejects(initialize({ ...options, mount: linked }), error => {
    assert.match(error.message, /Linked/);
    assert.equal(error.previousRuntimeAvailable, undefined);
    return true;
  });
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(listings.mock.callCount(), 0);
  reads.mock.restore();
  listings.mock.restore();
  validatePackage(options.mount);
  assert.equal(fs.existsSync(path.join(options.consumerRoot, '.vscode')), false);
});

test('settings hardlinks and ancestor links are refused before writes', async context => {
  const options = await fixture(context);
  const original = path.join(options.consumerRoot, 'untouched.json');
  fs.writeFileSync(original, '{}\n');
  fs.mkdirSync(path.join(options.consumerRoot, '.vscode'));
  fs.linkSync(original, path.join(options.consumerRoot, '.vscode/settings.json'));
  await assert.rejects(initialize(options), /linked input/);
  assert.equal(fs.readFileSync(original, 'utf8'), '{}\n');
  fs.rmSync(path.join(options.consumerRoot, '.vscode'), { recursive: true });
  fs.mkdirSync(path.join(options.consumerRoot, 'outside'));
  try { fs.symlinkSync(path.join(options.consumerRoot, 'outside'), path.join(options.consumerRoot, '.vscode'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') { context.skip('Platform disallows link creation'); return; } throw error; }
  await assert.rejects(initialize(options), /Linked/);
  assert.deepEqual(fs.readdirSync(path.join(options.consumerRoot, 'outside')), []);
});

test('diagnostics bound probes, never expose captured credentials, and remain warnings', async context => {
  const calls = [];
  const result = diagnostics({ probe(command, args, options) {
    calls.push({ command, args, options });
    return { status: 0, stdout: 'version 99.1.2 secret-do-not-log', stderr: 'secret-do-not-log' };
  } });
  assert.equal(result.budgetMs, 15000);
  assert.doesNotMatch(JSON.stringify(result), /secret-do-not-log/);
  assert.ok(calls.every(call => call.options.timeout <= 5000 && call.options.stdio[0] === 'ignore'));
  // A process a probe leaves behind must not hold a consumer directory open.
  assert.ok(calls.every(call => call.options.cwd === os.tmpdir() && call.options.env.AZURE_CORE_COLLECT_TELEMETRY === 'false'));
  assert.ok(calls.every(call => !call.args.includes('login') && !call.args.includes('get-access-token')));
  const options = await fixture(context);
  const initialized = await initialize({ ...options, diagnose() { throw new Error('optional failure'); } });
  assert.equal(initialized.ready, true);
  assert.match(initialized.warnings[0], /diagnostics failed/);
});

test('diagnostics run a Windows .cmd shim verbatim and probe az without its online version check', context => {
  const shim = 'C:\\Program Files\\Tool\\wbin\\az.cmd';
  const invocation = probeInvocation(shim, ['version', '--output', 'json'], 'win32');
  assert.equal(invocation.verbatim, true);
  assert.match(invocation.command, /cmd\.exe$/i);
  assert.deepEqual(invocation.args, ['/d', '/s', '/c', `""${shim}" version --output json"`]);
  assert.deepEqual(probeInvocation('/usr/bin/az', ['--version'], 'linux'), { command: '/usr/bin/az', args: ['--version'], verbatim: false });
  assert.deepEqual(probeInvocation('C:\\Tools\\gh.exe', ['auth', 'status'], 'win32'), { command: 'C:\\Tools\\gh.exe', args: ['auth', 'status'], verbatim: false });
  assert.equal(probeInvocation('C:\\a"b\\az.cmd', ['--version'], 'win32'), null);
  assert.equal(probeInvocation(shim, ['account', 'show & calc'], 'win32'), null);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit probe '));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fake = path.join(directory, process.platform === 'win32' ? 'az.cmd' : 'az');
  fs.writeFileSync(fake, process.platform === 'win32' ? '@echo args: %*\r\n' : '#!/bin/sh\necho "args: $*"\n', { mode: 0o755 });
  if (process.platform === 'win32') {
    const real = probeInvocation(fake, ['version', '--output', 'json']);
    const result = spawnSync(real.command, real.args, { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: real.verbatim, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'args: version --output json');
  }
  const savedPath = process.env.PATH;
  context.after(() => { process.env.PATH = savedPath; });
  // A relative PATH entry must still resolve once probes run from the temporary directory.
  process.env.PATH = path.relative(process.cwd(), directory);
  const calls = [];
  const report = diagnostics({ probe(command, args, options) {
    calls.push({ command, args, options });
    return { status: 0, stdout: '{"azure-core": "1.2.3", "azure-cli": "2.94.0"}', stderr: '' };
  } });
  const azCalls = calls.filter(call => [call.command, ...call.args].some(part => part.includes(directory)));
  assert.equal(azCalls.length, 2);
  assert.ok(azCalls.every(call => !call.args.join(' ').includes('--version')));
  assert.ok(azCalls.every(call => call.options.windowsVerbatimArguments === (process.platform === 'win32')));
  assert.ok(azCalls.every(call => call.options.timeout <= 5000));
  assert.equal(report.tools.find(tool => tool.name === 'az').version, '2.94.0');
});
function execute(command, args, cwd, env = process.env) {
  return spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
}

function fixtureGit(cwd, ...args) {
  const result = execute(process.platform === 'win32' ? 'git.exe' : 'git', ['--no-pager', '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], cwd);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function listFiles(root, relative = '') {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, child) : [child];
  }).sort();
}

function vendorFixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit vendor \u6d4b\u8bd5 '));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const upstream = path.join(root, 'upstream');
  fixtureGit(root, 'init', '--quiet', upstream);
  fixtureGit(upstream, 'config', 'core.autocrlf', 'false');
  for (const [relative, bytes] of snapshotInputs(sourceRoot)) {
    fs.mkdirSync(path.dirname(path.join(upstream, relative)), { recursive: true });
    fs.writeFileSync(path.join(upstream, relative), bytes.toString('utf8').replaceAll('\r\n', '\n'));
  }
  const commit = message => {
    fixtureGit(upstream, 'add', '--all');
    fixtureGit(upstream, 'commit', '--quiet', '-m', message);
    return fixtureGit(upstream, 'rev-parse', 'HEAD');
  };
  commit('A');
  fixtureGit(upstream, 'tag', 'v9.9.9');
  // A standalone copy proves the script runs as the single file a first install downloads.
  const script = path.join(root, 'download', 'vendor-package.mjs');
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(path.join(sourceRoot, 'install/vendor-package.mjs'), script);
  const consumerRoot = path.join(root, 'consumer');
  fs.mkdirSync(consumerRoot);
  // Each of these would turn a plain checkout's LF files into CRLF; the environment scope even
  // outranks repository-local configuration.
  const globalConfig = path.join(root, 'global.gitconfig');
  const globalAttributes = path.join(root, 'global.gitattributes');
  fs.writeFileSync(globalConfig, `[core]\n\tautocrlf = true\n\tattributesFile = ${globalAttributes.replaceAll('\\', '/')}\n`);
  fs.writeFileSync(globalAttributes, '* text eol=crlf\n');
  const vendor = (entry, ...args) => execute(process.execPath, [entry, '--repo', upstream, '--consumer-root', consumerRoot, ...args],
    root, { ...process.env, GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'true' });
  return { root, upstream, consumerRoot, mount: path.join(consumerRoot, '.copilot-toolkit'), script, commit, vendor,
    settings: path.join(consumerRoot, '.vscode/settings.json') };
}

test('vendored package keeps blob bytes, records the fetched commit and is wired by its own init', async context => {
  const fixture = vendorFixture(context);
  const result = fixture.vendor(fixture.script, '--ref', 'v9.9.9');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Ready\.[\s\S]*Vendored copilot-toolkit \S+ \([0-9a-f]{40}\) from v9\.9\.9\./);
  const manifest = validatePackage(fixture.mount);
  assert.equal(manifest.sourceCommit, fixtureGit(fixture.upstream, 'rev-parse', 'HEAD'));
  assert.equal(manifest.dirty, false);
  assert.deepEqual(listFiles(fixture.mount), [...payloadPaths, 'build/provenance.json', '.gitattributes', '.gitignore'].sort());
  assert.equal(fs.readFileSync(path.join(fixture.mount, '.gitattributes'), 'utf8'), '* -text\n');
  // A common consumer rule such as build/ must not leave the runtime out of the commit.
  fixtureGit(fixture.consumerRoot, 'init', '--quiet');
  fs.writeFileSync(path.join(fixture.consumerRoot, '.gitignore'), 'build/\n');
  const ignored = execute(process.platform === 'win32' ? 'git.exe' : 'git',
    ['check-ignore', '--quiet', '.copilot-toolkit/build/skills/work/SKILL.md'], fixture.consumerRoot);
  assert.equal(ignored.status, 1, ignored.stderr);
  fs.rmSync(path.join(fixture.consumerRoot, '.git'), { recursive: true, force: true });
  fs.rmSync(path.join(fixture.consumerRoot, '.gitignore'));
  // rules.md names no fragment, so its built bytes are its blob bytes; work/SKILL.md is generated
  // and must keep the blobs' line endings too.
  const skill = fs.readFileSync(path.join(fixture.mount, 'build/skills/pr-review/rules.md'));
  assert.deepEqual(skill, fs.readFileSync(path.join(fixture.upstream, '.github/skills/pr-review/rules.md')));
  assert.equal(skill.includes('\r'), false);
  assert.equal(fs.readFileSync(path.join(fixture.mount, 'build/skills/work/SKILL.md')).includes('\r'), false);
  const settings = JSON.parse(fs.readFileSync(fixture.settings, 'utf8'));
  assert.equal(settings['chat.agentSkillsLocations']['.copilot-toolkit/build/skills'], true);
  assert.equal(settings['chat.agentFilesLocations']['.copilot-toolkit/build/agents'], true);
  assert.deepEqual(fs.readdirSync(fixture.consumerRoot).sort(), ['.copilot-toolkit', '.vscode']);
});

test('the packaged script upgrades an unmodified package by commit and refuses to replace local work', async context => {
  const fixture = vendorFixture(context);
  assert.equal(fixture.vendor(fixture.script, '--ref', 'v9.9.9').status, 0);
  const settings = fs.readFileSync(fixture.settings);
  fs.appendFileSync(path.join(fixture.upstream, '.github/skills/work/SKILL.md'), '\nRevision B.\n');
  const commitB = fixture.commit('B');
  const upgraded = fixture.vendor(path.join(fixture.mount, 'install/vendor-package.mjs'), '--ref', commitB);
  assert.equal(upgraded.status, 0, upgraded.stderr);
  assert.match(upgraded.stdout, /replacing [0-9a-f]{40}\./);
  assert.equal(validatePackage(fixture.mount).sourceCommit, commitB);
  assert.match(fs.readFileSync(path.join(fixture.mount, 'build/skills/work/SKILL.md'), 'utf8'), /Revision B\.\n$/);
  assert.deepEqual(fs.readFileSync(fixture.settings), settings);

  const edited = path.join(fixture.mount, 'build/scripts/parse-input.mjs');
  const original = fs.readFileSync(edited);
  fs.appendFileSync(edited, '\n// local edit\n');
  const changes = fixture.vendor(fixture.script, '--ref', 'v9.9.9');
  assert.equal(changes.status, 1);
  assert.match(changes.stderr, /local changes/);
  assert.match(fs.readFileSync(edited, 'utf8'), /local edit/);
  fs.writeFileSync(edited, original);
  fs.writeFileSync(path.join(fixture.mount, 'notes.md'), 'mine\n');
  const unowned = fixture.vendor(fixture.script, '--ref', 'v9.9.9');
  assert.equal(unowned.status, 1);
  assert.match(unowned.stderr, /does not own: notes\.md/);
  fs.rmSync(path.join(fixture.mount, 'notes.md'));
  fs.writeFileSync(path.join(fixture.mount, '.gitattributes'), '* text=auto\n');
  const attributes = fixture.vendor(fixture.script, '--ref', 'v9.9.9');
  assert.equal(attributes.status, 1);
  assert.match(attributes.stderr, /\.gitattributes is missing or edited/);
  fs.writeFileSync(path.join(fixture.mount, '.gitattributes'), '* -text\n');
  fs.mkdirSync(path.join(fixture.mount, '.git'));
  const checkout = fixture.vendor(fixture.script, '--ref', 'v9.9.9');
  assert.equal(checkout.status, 1);
  assert.match(checkout.stderr, /Git checkout or submodule/);
  fs.rmSync(path.join(fixture.mount, '.git'), { recursive: true });
  assert.equal(validatePackage(fixture.mount).sourceCommit, commitB);
  assert.deepEqual(fs.readdirSync(fixture.consumerRoot).sort(), ['.copilot-toolkit', '.vscode']);
  for (const args of [[], ['--ref'], ['--ref', 'v1', '--ref', 'v2'], ['--unknown', 'x']]) {
    assert.equal(execute(process.execPath, [fixture.script, ...args], fixture.root).status, 2, args.join(' '));
  }
});

test('a failed init restores the previous package and leaves no partial install', async context => {
  const fixture = vendorFixture(context);
  assert.equal(fixture.vendor(fixture.script, '--ref', 'v9.9.9').status, 0);
  const before = validatePackage(fixture.mount);
  fs.writeFileSync(fixture.settings, '{ malformed');
  fs.appendFileSync(path.join(fixture.upstream, '.github/skills/work/SKILL.md'), '\nRevision B.\n');
  fixture.commit('B');
  const failed = fixture.vendor(fixture.script, '--ref', 'HEAD');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /previous package is restored/);
  assert.deepEqual(validatePackage(fixture.mount), before);
  assert.equal(fs.readFileSync(fixture.settings, 'utf8'), '{ malformed');
  fs.rmSync(fixture.mount, { recursive: true });
  const fresh = fixture.vendor(fixture.script, '--ref', 'HEAD');
  assert.equal(fresh.status, 1);
  assert.match(fresh.stderr, /Nothing was installed/);
  assert.deepEqual(fs.readdirSync(fixture.consumerRoot), ['.vscode']);
});

test('work saved to the package while vendoring stops the replacement', async context => {
  const fixture = vendorFixture(context);
  assert.equal(fixture.vendor(fixture.script, '--ref', 'v9.9.9').status, 0);
  const late = path.join(fixture.mount, 'late.md');
  const { vendorPackage } = await import('./vendor-package.mjs');
  const mkdtemp = fs.mkdtempSync;
  context.mock.method(fs, 'mkdtempSync', (prefix, ...args) => {
    if (path.basename(prefix) === '.copilot-toolkit-next-') fs.writeFileSync(late, 'saved during the build\n');
    return mkdtemp(prefix, ...args);
  });
  await assert.rejects(vendorPackage({ ref: 'v9.9.9', repo: fixture.upstream, consumerRoot: fixture.consumerRoot }),
    /does not own: late\.md[\s\S]* The previous package is restored\.$/);
  assert.equal(fs.readFileSync(late, 'utf8'), 'saved during the build\n');
  assert.deepEqual(fs.readdirSync(fixture.consumerRoot).sort(), ['.copilot-toolkit', '.vscode']);
});

test('vendoring ignores inherited Git repository and configuration selectors', async context => {
  const fixture = vendorFixture(context);
  const foreign = path.join(fixture.root, 'foreign.gitconfig');
  fs.writeFileSync(foreign, '');
  const result = execute(process.execPath, [fixture.script, '--repo', fixture.upstream, '--consumer-root', fixture.consumerRoot,
    '--ref', 'v9.9.9'], fixture.root, { ...process.env, GIT_CONFIG: foreign, GIT_DIR: path.join(fixture.root, 'missing.git') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(foreign, 'utf8'), '');
  assert.equal(validatePackage(fixture.mount).sourceCommit, fixtureGit(fixture.upstream, 'rev-parse', 'HEAD'));
});

test('a settings recovery backup left by a failed init survives removal of the failed package', async context => {
  const fixture = vendorFixture(context);
  assert.equal(fixture.vendor(fixture.script, '--ref', 'v9.9.9').status, 0);
  const before = validatePackage(fixture.mount);
  const { vendorPackage } = await import('./vendor-package.mjs');
  const spawn = childProcess.spawnSync;
  context.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== process.execPath || !String(args[0]).endsWith(path.join('install', 'init.mjs'))) return spawn(command, args, options);
    const recovery = path.join(path.dirname(path.dirname(args[0])), '.runtime-backup-test');
    fs.mkdirSync(recovery);
    fs.writeFileSync(path.join(recovery, 'settings.json'), 'original settings');
    return { status: 1, stdout: '', stderr: 'Activation failed; restoration failed.' };
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(vendorPackage({ ref: 'v9.9.9', repo: fixture.upstream, consumerRoot: fixture.consumerRoot }), error => {
      assert.match(error.message, /The previous package is restored\. Init kept a settings recovery backup at /);
      const kept = error.message.match(/recovery backup at (.+)\.$/)[1];
      assert.equal(fs.readFileSync(path.join(kept, 'settings.json'), 'utf8'), 'original settings');
      return true;
    });
  } finally {
    context.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(validatePackage(fixture.mount), before);
});

test('a failed restore keeps the previous package instead of cleaning up its backup', async context => {
  const fixture = vendorFixture(context);
  assert.equal(fixture.vendor(fixture.script, '--ref', 'v9.9.9').status, 0);
  const before = validatePackage(fixture.mount);
  fs.writeFileSync(fixture.settings, '{ malformed');
  const mount = path.join(fs.realpathSync.native(fixture.consumerRoot), '.copilot-toolkit');
  const { vendorPackage } = await import('./vendor-package.mjs');
  const remove = fs.rmSync;
  context.mock.method(fs, 'rmSync', (target, ...args) => {
    if (path.resolve(String(target)) === mount) throw new Error('Injected locked file');
    return remove(target, ...args);
  });
  await assert.rejects(vendorPackage({ ref: 'v9.9.9', repo: fixture.upstream, consumerRoot: fixture.consumerRoot }), error => {
    assert.match(error.message, /^Init failed: [\s\S]* Restoring failed: Injected locked file\. The previous package is kept at /);
    assert.deepEqual(validatePackage(error.message.match(/kept at (.+)\.$/)[1]), before);
    return true;
  });
});
