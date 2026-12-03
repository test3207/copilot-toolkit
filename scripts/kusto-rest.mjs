#!/usr/bin/env node
// kusto-rest.mjs -- read-only Azure Data Explorer (Kusto) REST helper for /work bugfix telemetry
// queries (skills/work/bugfix.md, Kusto Query Templates).
//
// One fixed code path instead of an improvised call: the agent writes KQL to a file, the script runs
// it with an az bearer token and prints the primary result table as JSON, capped so a large result
// does not flood the agent's context. It needs no Python, package registry or MCP server.
//
// Auth: `az account get-access-token --resource <cluster URL>`, so the token's audience is the cluster
// itself in any cloud; --resource overrides it. A cluster that authenticates the caller but grants no
// access answers 403.
//
// Read-only by construction: `query` sends KQL to /v1/rest/query and refuses a control command (text
// starting with "."); `show` runs only the fixed .show commands below on /v1/rest/mgmt. Nothing passes
// caller text to the management endpoint, which also runs .drop and .set-or-replace.
//
// Usage:
//   node kusto-rest.mjs query --cluster <https://host> --db <database> (--query-file <path> | --query <kql>)
//   node kusto-rest.mjs show databases --cluster <https://host>
//   node kusto-rest.mjs show tables --cluster <https://host> --db <database>
//   node kusto-rest.mjs show table-schema --cluster <https://host> --db <database> --table <name>
//   node kusto-rest.mjs show functions --cluster <https://host> --db <database>
//   common opts: [--max-rows <n>, default 200] [--out <path>] [--resource <token audience URL, default the cluster>]
//
// stdout = { columns: [{ name, type }], rowCount, truncated, rows: [[...]] }, one row per line; with --out the
// JSON goes to the file (path logged to stderr). rowCount counts every row the cluster returned; truncated
// says whether rows holds fewer.
// Exit codes: 0 ok | 2 usage error | 3 auth (no az token) | 4 HTTP or network error, a reply that is not a result,
//   or a query that did not complete (a limit or a partial failure; its rows would be incomplete).

import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCli, UsageError } from './cli-args.mjs';

const DEFAULT_MAX_ROWS = 200;
const MAX_ROWS_LIMIT = 10000;
const REQUEST_TIMEOUT_MS = 120000;

class ExitError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
// Signal an exit WITHOUT process.exit(): a hard exit while undici's keep-alive socket is mid
// teardown trips a libuv assertion on Windows. Throw instead; the top-level catch sets exitCode.
function fail(code, msg) { throw new ExitError(code, msg); }

// Entity names: letters, digits, underscore, space, dot and dash. Quoted as ['name'] in the command.
const ENTITY_NAME_RE = /^[\w .-]{1,1024}$/;

export const SHOW_COMMANDS = {
  databases: { needsDb: false, command: () => '.show databases' },
  tables: { needsDb: true, command: () => '.show tables' },
  'table-schema': { needsDb: true, command: (table) => `.show table ['${table}'] cslschema` },
  functions: { needsDb: true, command: () => '.show functions' },
};

// The cluster's origin, or a usage error. Only https://<host>[:port] is a cluster URL.
export function clusterOrigin(value) {
  let url;
  try { url = new URL(value); } catch { fail(2, `--cluster must be the cluster URL, https://<cluster host>, got "${value}"`); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    fail(2, `--cluster must be https://<host> with no path, query or credentials, got "${value}"`);
  }
  return url.origin;
}

// KQL whose first statement is a control command (".drop ...", ".show ..."), after comments and blank lines.
export function isControlCommand(kql) {
  const code = kql.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('//'));
  return code.length > 0 && code[0].startsWith('.');
}

// A query that hit a limit or failed part-way still answers HTTP 200: the rows it returned are incomplete,
// and the reason is in a top-level Exceptions list or in a QueryStatus row with severity Error or worse
// (0 critical .. 2 error, 3 warning, 4 info). Report it instead of the rows. Only tables the final
// table of contents marks QueryStatus are status: a result table may have the same column names.
export function assertComplete(response) {
  const exceptions = Array.isArray(response?.Exceptions) ? response.Exceptions : [];
  const describe = (e) => (typeof e === 'string' ? e : e?.error?.['@message'] || e?.error?.message || JSON.stringify(e));
  if (exceptions.length) fail(4, `the query did not complete, so its rows are incomplete: ${describe(exceptions[0]).slice(0, 800)}`);
  const tables = Array.isArray(response?.Tables) ? response.Tables : [];
  const columnsOf = (table) => (table?.Columns || []).map((c) => c.ColumnName);
  const contents = tables.length > 1 ? tables[tables.length - 1] : undefined;
  const [ordinal, kind] = ['Ordinal', 'Kind'].map((name) => columnsOf(contents).indexOf(name));
  const statusTables = ordinal < 0 || kind < 0 ? []
    : (contents.Rows || []).filter((row) => row[kind] === 'QueryStatus').map((row) => tables[row[ordinal]]).filter(Boolean);
  for (const table of statusTables) {
    const names = columnsOf(table);
    const severity = names.indexOf('Severity');
    const description = names.indexOf('StatusDescription');
    if (severity < 0 || description < 0) continue;
    const failed = (table.Rows || []).find((row) => typeof row[severity] === 'number' && row[severity] <= 2);
    if (failed) fail(4, `the query did not complete, so its rows are incomplete: ${String(failed[description]).slice(0, 800)}`);
  }
}

// A Kusto long beyond 2^53 would round in a JavaScript number and corrupt an identifier, so such an
// integer keeps its exact digits (JSON.rawJSON, written back unchanged by JSON.stringify). A runtime
// without source access cannot do that, and the reply is refused rather than rounded.
export function parseReply(text) {
  return JSON.parse(text, (key, value, context) => {
    if (typeof value !== 'number' || Number.isSafeInteger(value) || !Number.isInteger(value)) return value;
    const source = context?.source;
    // A literal with a fraction or exponent (1e20) is a real: the double is exactly what Kusto sent.
    if (typeof source === 'string' && !/^-?\d+$/.test(source)) return value;
    if (typeof source === 'string' && typeof JSON.rawJSON === 'function') return JSON.rawJSON(source);
    return fail(4, `the reply holds an integer beyond JavaScript's exact range (${source ?? value}) that this Node.js cannot keep exact; use Node.js 22 or later`);
  });
}

// The first table of a v1 response is the primary result; later tables are status and table-of-contents.
export function primaryResult(response, maxRows) {
  const table = Array.isArray(response?.Tables) ? response.Tables[0] : undefined;
  if (!table || !Array.isArray(table.Columns) || !Array.isArray(table.Rows)) fail(4, 'the cluster replied without a result table');
  return {
    columns: table.Columns.map((c) => ({ name: c.ColumnName, type: c.ColumnType ?? c.DataType ?? null })),
    rows: table.Rows.slice(0, maxRows),
    rowCount: table.Rows.length,
    truncated: table.Rows.length > maxRows,
  };
}

// An actionable message for a non-2xx reply; Kusto puts the reason in error["@message"] or error.message.
export function httpError(status, text, origin) {
  let reason = '';
  try {
    const error = JSON.parse(text).error;
    reason = error?.['@message'] || error?.message || '';
  } catch { reason = text.slice(0, 800); }
  const detail = reason ? `\n${reason.slice(0, 800)}` : '';
  if (status === 401) return `HTTP 401 from ${origin}: the token was not accepted. Run \`az login\` (or sign in to the tenant that owns the cluster) and retry.${detail}`;
  if (status === 403) return `HTTP 403 from ${origin}: signed in, but not authorized on this cluster or database. Request access (for example just-in-time access) or use a source you can read.${detail}`;
  return `HTTP ${status} from ${origin}.${detail}`;
}

function getToken(resource) {
  try {
    const out = execSync(`az account get-access-token --resource ${resource} --query accessToken -o tsv`, {
      stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: { ...process.env, AZURE_CORE_COLLECT_TELEMETRY: 'false' },
    }).trim();
    if (!out) throw new Error('empty token');
    return out;
  } catch (e) {
    return fail(3, `could not get a Kusto token via az (resource ${resource}). Run \`az login\`. ${(e.stderr || e.message || '').toString().trim()}`);
  }
}

async function kustoFetch(origin, endpoint, db, csl, token) {
  const url = `${origin}/v1/rest/${endpoint}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json',
        'x-ms-app': 'copilot-toolkit-kusto-rest', 'x-ms-client-request-id': `copilot-toolkit;${randomUUID()}`,
      },
      body: JSON.stringify(db ? { db, csl } : { csl }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    return fail(4, `${e.name === 'TimeoutError' ? `no reply within ${REQUEST_TIMEOUT_MS / 1000} s` : `network error: ${e.message}`} calling ${url}`);
  }
  let text;
  // The body arrives after fetch resolves, so a reset or the timeout can still strike here.
  try { text = await res.text(); } catch (e) {
    return fail(4, `${e.name === 'TimeoutError' ? `no complete reply within ${REQUEST_TIMEOUT_MS / 1000} s` : `network error: ${e.message}`} reading the reply from ${url}`);
  }
  if (!res.ok) return fail(4, httpError(res.status, text, origin));
  try { return parseReply(text); } catch (e) {
    if (e instanceof ExitError) throw e;
    return fail(4, `${origin} returned non-JSON (status ${res.status})`);
  }
}

// One line per row keeps a wide result readable and compact in the agent's context.
export function render({ columns, rowCount, truncated, rows }) {
  const head = JSON.stringify({ columns, rowCount, truncated });
  const body = rows.map((row) => `  ${JSON.stringify(row)}`).join(',\n');
  return `${head.slice(0, -1)},"rows":[${body ? `\n${body}\n` : ''}]}\n`;
}

function output(result, outPath) {
  const json = render(result);
  if (outPath) { mkdirSync(path.dirname(outPath), { recursive: true }); writeFileSync(outPath, json); console.error(`kusto-rest: wrote ${outPath}`); }
  else process.stdout.write(json);
}

async function main() {
  let cli;
  try {
    cli = parseCli(process.argv.slice(2), {
      options: Object.fromEntries(['cluster', 'db', 'query-file', 'query', 'table', 'max-rows', 'out', 'resource'].map((name) => [name, { type: 'string' }])),
      positionals: [1, 2],
    });
  } catch (error) {
    if (error instanceof UsageError) fail(2, error.message);
    throw error;
  }
  const [op, kind] = cli.positionals;
  const opts = cli.values;
  if (op !== 'query' && op !== 'show') fail(2, `first argument must be "query" or "show", got "${op}"`);
  if (op === 'query' && kind !== undefined) fail(2, `unexpected argument "${kind}"`);
  if (op === 'show' && !Object.hasOwn(SHOW_COMMANDS, kind)) fail(2, `show needs one of: ${Object.keys(SHOW_COMMANDS).join(' | ')}`);
  if (!opts.cluster) fail(2, `${op} needs --cluster`);
  const origin = clusterOrigin(opts.cluster);
  const maxRows = opts['max-rows'] === undefined ? DEFAULT_MAX_ROWS : Number(opts['max-rows']);
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS_LIMIT) fail(2, `--max-rows must be a whole number from 1 to ${MAX_ROWS_LIMIT}, got "${opts['max-rows']}"`);
  const resource = opts.resource ?? origin;
  if (!/^https:\/\/[\w.-]+\/?$/.test(resource)) fail(2, `--resource must be an https audience URL, got "${resource}"`);
  if (opts.db !== undefined && !ENTITY_NAME_RE.test(opts.db)) fail(2, `--db must be a database name, got "${opts.db}"`);

  let endpoint;
  let csl;
  if (op === 'query') {
    if (!opts.db) fail(2, 'query needs --db');
    if ((opts['query-file'] === undefined) === (opts.query === undefined)) fail(2, 'query needs exactly one of --query-file or --query');
    if (opts.table !== undefined) fail(2, '--table applies only to show table-schema');
    if (opts['query-file'] !== undefined) {
      try { csl = readFileSync(opts['query-file'], 'utf8'); } catch (e) { fail(2, `cannot read --query-file ${opts['query-file']}: ${e.message}`); }
    } else {
      csl = opts.query;
    }
    if (!csl.trim()) fail(2, 'the query is empty');
    if (isControlCommand(csl)) fail(2, 'query runs KQL only; a control command (starting with ".") is refused. For metadata use: show databases | tables | table-schema | functions');
    endpoint = 'query';
  } else {
    const spec = SHOW_COMMANDS[kind];
    if (opts['query-file'] !== undefined || opts.query !== undefined) fail(2, 'show takes no query');
    if (spec.needsDb && !opts.db) fail(2, `show ${kind} needs --db`);
    if (kind === 'table-schema' ? !opts.table : opts.table !== undefined) fail(2, kind === 'table-schema' ? 'show table-schema needs --table' : '--table applies only to show table-schema');
    if (opts.table !== undefined && !ENTITY_NAME_RE.test(opts.table)) fail(2, `--table must be a table name, got "${opts.table}"`);
    csl = spec.command(opts.table);
    endpoint = 'mgmt';
  }

  const token = getToken(resource);
  const response = await kustoFetch(origin, endpoint, opts.db, csl, token);
  assertComplete(response);
  output(primaryResult(response, maxRows), opts.out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    if (e instanceof ExitError) { if (e.message) console.error(`kusto-rest: ${e.message}`); process.exitCode = e.code; }
    else { console.error(`kusto-rest: ${e.stack || e.message}`); process.exitCode = 1; }
  });
}
