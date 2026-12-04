// rest-common.mjs -- what the REST helpers (ado-rest, github-rest, kusto-rest) share: how they exit,
// how they write a result, and how ado-rest and kusto-rest ask az for a bearer token.

import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname } from 'node:path';

export class ExitError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Signal an exit WITHOUT process.exit(): a hard exit while undici's keep-alive socket is mid
// teardown trips a libuv assertion on Windows. Throw instead; runMain sets exitCode.
export function fail(code, message) { throw new ExitError(code, message); }

export function runMain(name, main) {
  main().catch((e) => {
    if (e instanceof ExitError) { if (e.message) console.error(`${name}: ${e.message}`); process.exitCode = e.code; }
    else { console.error(`${name}: ${e.stack || e.message}`); process.exitCode = 1; }
  });
}

// With outPath the data goes to that file (its path logged to stderr); otherwise to stdout, ending in a newline.
export function writeOutput(name, data, outPath) {
  if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, data); console.error(`${name}: wrote ${outPath}`); }
  else process.stdout.write(data.endsWith('\n') ? data : `${data}\n`);
}

// The caller validates `resource` (a GUID or an https URL), so it is safe in the command line. az runs
// from the temporary directory with telemetry off: its telemetry uploader outlives the call, and
// with the caller's directory as its working directory it kept that directory from being deleted.
export function azToken(resource, service) {
  try {
    const out = execSync(`az account get-access-token --resource ${resource} --query accessToken -o tsv`, {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000, windowsHide: true,
      cwd: os.tmpdir(), env: { ...process.env, AZURE_CORE_COLLECT_TELEMETRY: 'false' },
    }).trim();
    if (!out) throw new Error('empty token');
    return out;
  } catch (e) {
    return fail(3, `could not get ${service} token via az (resource ${resource}). Run \`az login\`. ${(e.stderr || e.message || '').toString().trim()}`);
  }
}
