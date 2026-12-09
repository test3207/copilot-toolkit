import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runtimeFiles, bootstrapFiles, runtimePath, hash, identity, safePath, readBytes, writeBytes,
  validatePackage, validateVendor, validateActiveRuntime, activateRuntime } from '../install/runtime.mjs';

const buildInputs = ['scripts/build.mjs'];
// Text that more than one shipped file must carry in full lives once here. A shipped Markdown file
// names a fragment on a line of its own, `<!-- include: <name>.md -->`, and the build writes the
// fragment's text in place of that line. Text after the marker on the same line is a note for a
// reader of the unbuilt source, and goes with the line. Fragments do not ship and cannot include each other.
export const fragmentFiles = ['closure-validator-gate.md', 'closure-validator-inputs.md', 'closure-validator-refuted-note.md',
  'closure-validator-summary-counts.md', 'coding-standards-paths.md', 'pr-review-agent-inputs.md', 'pr-review-auto-links.md', 'pr-review-file-links.md',
  'pr-review-instruction-files.md', 'pr-review-tag-allowlist.md', 'terminal-safety-rules.md', 'toolkit-root-input.md', 'toolkit-root-resolution.md',
  'work-explorer-dispatch-inputs.md', 'work-publish-design-confirm.md',
].map(name => `.github/fragments/${name}`);

export function snapshotInputs(sourceRoot) {
  return new Map([...runtimeFiles, ...bootstrapFiles, ...buildInputs, ...fragmentFiles].sort()
    .map(relative => [relative, readBytes(sourceRoot, relative)]));
}

// Returns the input bytes themselves when the file names no fragment, so a caller can tell a
// generated file by identity. Records each fragment it writes in `used`.
export function expandIncludes(relative, bytes, fragments, used = new Set()) {
  if (!relative.endsWith('.md')) return bytes;
  const text = bytes.toString('utf8');
  if (!text.includes('<!-- include:')) return bytes;
  const lines = text.split('\n').map(line => {
    if (!line.includes('<!-- include:')) return line;
    const name = line.match(/^<!-- include: ([a-z0-9-]+\.md) -->(?: (?:(?!<!-- include:)[^\r])+)?\r?$/)?.[1];
    if (!name) throw new Error(`Malformed include in ${relative}: ${line.trim()}`);
    const fragment = fragments.get(name);
    if (!fragment) throw new Error(`Unknown fragment ${name} in ${relative}`);
    const body = fragment.toString('utf8');
    if (body.includes('<!-- include:')) throw new Error(`Fragment ${name} includes another fragment`);
    used.add(name);
    // The include line keeps its own line ending; the fragment's last one gives way to it.
    return body.replace(/\r?\n$/, '') + (line.endsWith('\r') ? '\r' : '');
  });
  return Buffer.from(lines.join('\n'), 'utf8');
}

function git(sourceRoot, args) {
  const repositoryEnv = new Set([
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_QUARANTINE_PATH', 'GIT_NAMESPACE',
    'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_PREFIX',
    'GIT_INTERNAL_SUPER_PREFIX', 'GIT_IMPLICIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES',
    'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_TEMPLATE_DIR', 'GIT_CONFIG',
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !repositoryEnv.has(key.toUpperCase())));
  const result = spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', ['--no-pager', ...args], {
    cwd: sourceRoot, encoding: 'utf8', timeout: 10000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (result.error || result.status !== 0) throw new Error('Source provenance requires a readable Git checkout');
  return result.stdout.trim();
}

export async function stageBuild({ sourceRoot, stagingParent, fault = () => {} }) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node 24 or newer is required');
  const checkout = fs.realpathSync.native(git(sourceRoot, ['rev-parse', '--show-toplevel']));
  const selected = fs.realpathSync.native(safePath(sourceRoot));
  if ((process.platform === 'win32' ? checkout.toLowerCase() : checkout) !==
    (process.platform === 'win32' ? selected.toLowerCase() : selected)) {
    throw new Error('Build requires the toolkit source checkout, not a consumer parent checkout');
  }
  const inputs = snapshotInputs(sourceRoot);
  const sourceCommit = git(sourceRoot, ['rev-parse', '--verify', 'HEAD']);
  const dirty = git(sourceRoot, ['status', '--porcelain', '--untracked-files=all', '--', ...inputs.keys()]) !== '';
  const root = fs.mkdtempSync(path.join(safePath(stagingParent), '.toolkit-stage-'));
  try {
    writeBytes(root, '.gitignore', '*\n');
    const fragments = new Map(fragmentFiles.map(relative => [path.posix.basename(relative), inputs.get(relative)]));
    const used = new Set();
    const payload = [];
    for (const [relative, bytes] of inputs) {
      if (buildInputs.includes(relative) || fragmentFiles.includes(relative)) continue;
      const bootstrap = bootstrapFiles.includes(relative);
      const target = bootstrap ? relative : `build/${runtimePath(relative)}`;
      const output = bootstrap ? bytes : expandIncludes(relative, bytes, fragments, used);
      writeBytes(root, target, output);
      payload.push(output === bytes ? { path: target, sha256: hash(output) } : { path: target, sha256: hash(output), generated: true });
    }
    const unused = [...fragments.keys()].filter(name => !used.has(name));
    if (unused.length) throw new Error(`Unused fragment: ${unused.join(', ')}`);
    payload.sort((left, right) => left.path < right.path ? -1 : 1);
    const inputEntries = [...inputs].map(([relative, bytes]) => ({ path: relative, sha256: hash(bytes) }));
    const manifest = { version: 2, sourceCommit, dirty, inputs: inputEntries, inputsHash: identity(inputEntries),
      payload, payloadHash: identity(payload) };
    writeBytes(root, 'build/.gitignore', '*\n');
    writeBytes(root, 'build/provenance.json', `${JSON.stringify(manifest, null, 2)}\n`);
    fault('staged', root);
    validatePackage(root);
    return { root, manifest };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export async function build({ sourceRoot = fileURLToPath(new URL('../', import.meta.url)), fault } = {}) {
  const candidate = await stageBuild({ sourceRoot, stagingParent: sourceRoot, fault });
  try {
    activateRuntime({ mount: sourceRoot, candidate: candidate.root, fault });
    return candidate.manifest;
  } finally {
    fs.rmSync(candidate.root, { recursive: true, force: true });
  }
}

// Stages and validates the build in a temporary directory, then removes it: the source checkout and
// its active runtime stay as they are, so a session that runs from that runtime is not disturbed.
// Activation would also validate the checkout's own vendor tree, which the staged copy cannot show.
export async function checkBuild({ sourceRoot = fileURLToPath(new URL('../', import.meta.url)) } = {}) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-build-check-'));
  try {
    // The builder refuses linked ancestors, and a temporary directory can sit under one (macOS /var).
    const { manifest } = await stageBuild({ sourceRoot, stagingParent: fs.realpathSync.native(temporary) });
    validateVendor(sourceRoot);
    return manifest;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const check = process.argv.length === 3 && process.argv[2] === '--check';
  if (process.argv.length !== 2 && !check) {
    console.error('Usage: node scripts/build.mjs [--check]');
    process.exitCode = 2;
  } else if (check) {
    try {
      const manifest = await checkBuild();
      console.log(`Build check passed: ${manifest.sourceCommit} ${manifest.inputsHash}; build/ unchanged.`);
    } catch (error) {
      console.error(`Build check failed; build/ unchanged. ${error.message}`);
      process.exitCode = 1;
    }
  } else {
    const mount = fileURLToPath(new URL('../', import.meta.url));
    let previous;
    try { previous = validateActiveRuntime(mount); } catch {}
    try {
      const manifest = await build();
      console.log(`Runtime built: ${manifest.sourceCommit} ${manifest.inputsHash}; discovery unchanged. Run install/init.mjs to initialize.`);
    } catch (error) {
      let available = false;
      try {
        const current = validateActiveRuntime(mount);
        available = Boolean(previous && current.inputsHash === previous.inputsHash && current.payloadHash === previous.payloadHash);
      } catch {}
      console.error(`Build failed; this attempt is not ready. Valid runtime available: ${available}. ${error.message}`);
      process.exitCode = 1;
    }
  }
}