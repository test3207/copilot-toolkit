#!/usr/bin/env node
// Vendor a built copilot-toolkit package into a consumer repository.
//
// Usage, from the consumer root:
//   node vendor-package.mjs --ref <tag|commit> [--consumer-root <path>] [--repo <url>]
//
// Fetches <ref> into a temporary checkout without line-ending conversion, builds it with that
// revision's own builder and replaces <consumer-root>/.copilot-toolkit with the complete package:
// build/ (the plugin runtime and its provenance) and the install/ bootstrap. A .gitattributes keeps
// the committed bytes unconverted, so they keep matching the provenance hashes on every checkout,
// and a .gitignore keeps consumer ignore rules from leaving files out. The package's own init then
// wires discovery. An existing .copilot-toolkit is replaced only when
// it is an unmodified vendored package.
//
// Keep this file self-contained: a first install runs it as a single downloaded file.
//
// Exit codes: 0 = vendored, 1 = failed (the previous package is kept), 2 = bad usage.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mountName = '.copilot-toolkit';
// Written beside the package and not covered by provenance. The attributes keep committed bytes
// unconverted; the ignore file re-includes the package when consumer rules ignore, say, build/.
const localFiles = { '.gitattributes': '* -text\n', '.gitignore': '!*\n' };
// The same repository and configuration selectors that scripts/build.mjs strips.
const repositoryEnv = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_QUARANTINE_PATH', 'GIT_NAMESPACE',
  'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_PREFIX',
  'GIT_INTERNAL_SUPER_PREFIX', 'GIT_IMPLICIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_TEMPLATE_DIR', 'GIT_CONFIG',
]);

export function parseArguments(values) {
  const flags = { '--ref': 'ref', '--repo': 'repo', '--consumer-root': 'consumerRoot' };
  const options = { repo: 'https://github.com/test3207/copilot-toolkit.git', consumerRoot: process.cwd() };
  const seen = new Set();
  for (let index = 0; index < values.length; index += 2) {
    const key = flags[values[index]];
    const value = values[index + 1];
    if (!key || seen.has(key) || !value || value.startsWith('--')) throw new Error('Unknown, repeated or valueless option');
    seen.add(key);
    options[key] = value;
  }
  if (!options.ref) throw new Error('--ref is required');
  return options;
}

function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !repositoryEnv.has(key.toUpperCase())));
  const result = spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', ['--no-pager', ...args], {
    cwd, encoding: 'utf8', timeout: 120000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  }
  return result.stdout.trim();
}

function listFiles(root, relative = '') {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`${mountName} contains a link: ${child}`);
    return entry.isDirectory() ? listFiles(root, child) : [child];
  });
}

// Replacing the mount must not lose work: only an unmodified package and the local files written
// here may be present.
async function inspectExisting(mount) {
  const stat = fs.lstatSync(mount, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory()) throw new Error(`${mountName} is not a directory`);
  if (fs.existsSync(path.join(mount, '.git'))) throw new Error(`${mountName} is a Git checkout or submodule; remove it before vendoring`);
  const runtime = path.join(mount, 'install', 'runtime.mjs');
  if (!fs.existsSync(runtime)) throw new Error(`${mountName} is not a vendored package; remove it before vendoring`);
  const { validatePackage } = await import(pathToFileURL(runtime).href);
  let manifest;
  try {
    manifest = validatePackage(mount);
  } catch (error) {
    throw new Error(`${mountName} has local changes or is incomplete (${error.message}); restore or remove it first`);
  }
  for (const [name, content] of Object.entries(localFiles)) {
    const file = path.join(mount, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || fs.readFileSync(file, 'utf8') !== content) {
      throw new Error(`${mountName} has local changes (${name} is missing or edited); restore or remove it first`);
    }
  }
  const owned = new Set([...manifest.payload.map(entry => entry.path), 'build/provenance.json', ...Object.keys(localFiles)]);
  const unowned = listFiles(mount).filter(file => !owned.has(file));
  if (unowned.length) throw new Error(`${mountName} contains files the package does not own: ${unowned.join(', ')}`);
  return manifest;
}

export async function vendorPackage({ ref, repo, consumerRoot }) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node 24 or newer is required');
  consumerRoot = fs.realpathSync.native(path.resolve(consumerRoot));
  const mount = path.join(consumerRoot, mountName);
  const previous = await inspectExisting(mount);
  // The builder refuses linked ancestors, and a temporary directory can sit under one (macOS /var).
  const temporary = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-toolkit-vendor-')));
  let next = null;
  let backup = null;
  let swapped = false;
  try {
    const source = path.join(temporary, 'source');
    git(temporary, ['init', '--quiet', source]);
    // info/attributes outranks .gitattributes and core.attributesFile, and -text also disables
    // core.autocrlf and core.eol from any configuration scope, so files keep their blob bytes.
    fs.mkdirSync(path.join(source, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(source, '.git', 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n');
    git(source, ['config', 'core.autocrlf', 'false']);
    git(source, ['fetch', '--quiet', '--depth', '1', repo, ref]);
    git(source, ['checkout', '--quiet', '--detach', 'FETCH_HEAD']);
    const { stageBuild } = await import(pathToFileURL(path.join(source, 'scripts', 'build.mjs')).href);
    const { validatePackage } = await import(pathToFileURL(path.join(source, 'install', 'runtime.mjs')).href);
    const candidate = await stageBuild({ sourceRoot: source, stagingParent: temporary });
    // Read before init writes settings, so nothing after a successful init can fail.
    const { version } = JSON.parse(fs.readFileSync(path.join(candidate.root, 'build', 'plugin.json'), 'utf8'));
    if (candidate.manifest.dirty) throw new Error('The fetched revision did not build cleanly');
    next = fs.mkdtempSync(path.join(consumerRoot, `${mountName}-next-`));
    for (const relative of [...candidate.manifest.payload.map(entry => entry.path), 'build/provenance.json']) {
      fs.mkdirSync(path.dirname(path.join(next, relative)), { recursive: true });
      fs.copyFileSync(path.join(candidate.root, relative), path.join(next, relative));
    }
    for (const [name, content] of Object.entries(localFiles)) fs.writeFileSync(path.join(next, name), content);
    validatePackage(next);
    if (previous) {
      backup = fs.mkdtempSync(path.join(consumerRoot, `${mountName}-previous-`));
      fs.renameSync(mount, path.join(backup, mountName));
      // The fetch and build take a while; work saved in the meantime must stop the replacement.
      await inspectExisting(path.join(backup, mountName));
    }
    fs.renameSync(next, mount);
    next = null;
    swapped = true;
    const init = spawnSync(process.execPath, [path.join(mount, 'install', 'init.mjs'), '--consumer-root', consumerRoot], {
      cwd: consumerRoot, encoding: 'utf8', timeout: 120000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (init.status !== 0) throw new Error(`Init failed: ${(init.stderr || init.error?.message || '').trim()}`);
    return { version, sourceCommit: candidate.manifest.sourceCommit, previous: previous?.sourceCommit ?? null, init: init.stdout };
  } catch (error) {
    if (!backup && !swapped) throw error;
    const retained = [];
    const recovery = () => retained.length ? ` Init kept a settings recovery backup at ${retained.join(', ')}.` : '';
    try {
      if (swapped) {
        // A failed init whose own restore failed keeps its settings backup inside the mount.
        for (const name of fs.readdirSync(mount).filter(entry => entry.startsWith('.runtime-backup-'))) {
          const kept = path.join(consumerRoot, `${mountName}${name}`);
          fs.renameSync(path.join(mount, name), kept);
          retained.push(kept);
        }
        fs.rmSync(mount, { recursive: true, force: true });
      }
      if (backup) fs.renameSync(path.join(backup, mountName), mount);
    } catch (restoreError) {
      // The backup is the only intact copy of the previous package; never let cleanup delete it.
      const kept = backup;
      backup = null;
      throw new Error(`${error.message} Restoring failed: ${restoreError.message}.`
        + `${kept ? ` The previous package is kept at ${path.join(kept, mountName)}.` : ''}${recovery()}`, { cause: error });
    }
    throw new Error(`${error.message} ${previous ? 'The previous package is restored.' : 'Nothing was installed.'}${recovery()}`, { cause: error });
  } finally {
    for (const leftover of [temporary, next, backup]) {
      if (!leftover) continue;
      try {
        fs.rmSync(leftover, { recursive: true, force: true });
      } catch {
        console.error(`Could not remove ${leftover}; delete it by hand.`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}. Usage: node vendor-package.mjs --ref <tag|commit> [--consumer-root <path>] [--repo <url>]`);
    process.exitCode = 2;
  }
  if (options) {
    try {
      const result = await vendorPackage(options);
      process.stdout.write(result.init);
      console.log(`Vendored copilot-toolkit ${result.version} (${result.sourceCommit}) from ${options.ref}`
        + `${result.previous ? `, replacing ${result.previous}` : ''}.`);
      console.log(`Commit ${mountName}/ and .vscode/settings.json, then reload VS Code.`);
    } catch (error) {
      console.error(`Vendoring failed. ${error.message}`);
      process.exitCode = 1;
    }
  }
}
