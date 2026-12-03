#!/usr/bin/env node
// ado-rest.mjs -- deterministic Azure DevOps REST helper, the only ADO transport of the toolkit
// (pr-review, work, onboard-repo).
//
// The agent calls one fixed code path instead of improvising each call (right URL /
// api-version / escaping / payload shape every time), and payloads go to files instead of
// the agent's context.
//
// Auth: an ADO bearer token from `az account get-access-token --resource <resourceGuid>`
// (well-known public ADO resource GUID by default; override for sovereign clouds).
//
// Usage:
//   node ado-rest.mjs <op> --org <o> --project <p> [op args] [opts]
//
//   repository and pull request ops:
//     get-repo      --repo-name                                        -> {id,name,defaultBranch}
//     get-pr        --repo-guid --pr-id                                -> --out (default raw-pr.json)
//     get-threads   --repo-guid --pr-id                                -> --out (default raw-threads.json)
//     post-comment  --repo-guid --pr-id --body-file <p>                -> {threadId,...}
//     list-prs      --repo-guid                                        -> the signed-in user's active PRs
//     create-pr     --repo-guid --source <branch> --target <branch> --title <t> --body-file <p>
//                   [--draft]                                          -> {id,url}
//   work item ops (--project is the work-item project):
//     get-work-item     --id <id>                                      -> {id,type,title,body fields,parentId,...}
//     create-work-item  --type <type> --title <t> --body-file <p> [--parent-id <id>] [--area-path <path>]
//                                                                      -> {id,url}
//     comment-work-item --id <id> --body-file <p> [--format html|markdown]
//                                                                      -> {commentId} (body is HTML by default)
//     link-pr           --id <id> --pr-id <id>                         -> {linked,alreadyLinked}
//                       (the pull request must be in the same org as the work item)
//
//   common opts: [--resource-guid <g>] [--out <path>] [--api-version 7.1]
//
// Exit codes: 0 ok | 2 usage error | 3 auth (no az token) | 4 HTTP non-2xx / non-JSON.
// Without --out, JSON goes to stdout; with --out it is written to the file (path logged to stderr).

import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';

const DEFAULT_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'; // public ADO
const DEFAULT_API = '7.1';
const COMMENTS_API = '7.1-preview.4'; // the work-item comments API is preview-only

class ExitError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
// Signal an exit WITHOUT process.exit(): a hard exit while undici's keep-alive socket is mid
// teardown trips a libuv assertion on Windows. Throw instead; the top-level catch sets exitCode.
function fail(code, msg) { throw new ExitError(code, msg); }

const STRING_OPTIONS = ['org', 'project', 'repo-guid', 'pr-id', 'repo-name', 'body-file', 'out', 'api-version', 'resource-guid',
  'source', 'target', 'title', 'id', 'type', 'parent-id', 'area-path', 'format'];

function parseArgs(argv) {
  let parsed;
  try {
    parsed = parseCli(argv, {
      options: { ...Object.fromEntries(STRING_OPTIONS.map((name) => [name, { type: 'string' }])), draft: { type: 'boolean' }, help: { type: 'boolean' } },
      positionals: [0, 1],
    });
  } catch (error) {
    if (error instanceof UsageError) fail(2, error.message);
    throw error;
  }
  return { op: parsed.positionals[0] ?? '', opts: parsed.values };
}

function getToken(resourceGuid) {
  if (!/^[0-9a-fA-F-]{36}$/.test(resourceGuid)) fail(2, `--resource-guid must be a GUID, got "${resourceGuid}"`);
  try {
    const out = execSync(
      `az account get-access-token --resource ${resourceGuid} --query accessToken -o tsv`,
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000, windowsHide: true },
    ).trim();
    if (!out) throw new Error('empty token');
    return out;
  } catch (e) {
    return fail(3, `could not get an ADO token via az (resource ${resourceGuid}). Run \`az login\`. ${(e.stderr || e.message || '').toString().trim()}`);
  }
}

async function adoFetch(url, token, init = {}) {
  let res;
  try {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
  } catch (e) {
    return fail(4, `network error calling ADO: ${e.message}. URL: ${url}`);
  }
  const text = await res.text();
  if (res.status === 203) {
    return fail(4, `HTTP 203 (Non-Authoritative) -- the az token is authenticated but NOT authorized for org "${new URL(url).host}". Re-run \`az login --tenant <id>\` for that org's tenant. URL: ${url}`);
  }
  if (!res.ok) return fail(4, `HTTP ${res.status} from ADO. URL: ${url}\n${text.slice(0, 800)}`);
  try { return JSON.parse(text); }
  catch { return fail(4, `ADO returned non-JSON (status ${res.status}) -- usually a sign-in redirect stub == token not authorized for this org. URL: ${url}`); }
}

function output(obj, outPath) {
  const json = `${JSON.stringify(obj, null, 2)}\n`;
  if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, json); console.error(`ado-rest: wrote ${outPath}`); }
  else process.stdout.write(json);
}

const OPS = {
  'get-repo': ['repo-name'],
  'get-pr': ['repo-guid', 'pr-id'],
  'get-threads': ['repo-guid', 'pr-id'],
  'post-comment': ['repo-guid', 'pr-id', 'body-file'],
  'list-prs': ['repo-guid'],
  'create-pr': ['repo-guid', 'source', 'target', 'title', 'body-file'],
  'get-work-item': ['id'],
  'create-work-item': ['type', 'title', 'body-file'],
  'comment-work-item': ['id', 'body-file'],
  'link-pr': ['id', 'pr-id'],
};

// ADO limits a pull request description to 4000 characters.
const PR_DESCRIPTION_LIMIT = 4000;

// A project or repository name may arrive plain (registry) or already percent-encoded (taken from a
// git remote URL); decoding first keeps "My Project" and "My%20Project" from becoming "My%2520Project".
function pathSegment(name) {
  let plain = name;
  try { plain = decodeURIComponent(name); } catch { /* not valid percent-encoding: use as given */ }
  return encodeURIComponent(plain);
}

const stripHeads = (ref) => (ref || '').replace(/^refs\/heads\//, '');
const headsRef = (branch) => (branch.startsWith('refs/') ? branch : `refs/heads/${branch}`);

async function main() {
  const { op, opts } = parseArgs(process.argv.slice(2));
  if (!op || op === 'help' || opts.help) {
    fail(op ? 0 : 2, `ops: ${Object.keys(OPS).join(' | ')} (see header for args)`);
  }
  if (!OPS[op]) fail(2, `unknown op "${op}". One of: ${Object.keys(OPS).join(' | ')}`);
  const org = opts.org;
  const project = opts.project;
  if (!org || !project) fail(2, `${op} needs --org and --project`);
  const missing = OPS[op].filter((key) => !opts[key]);
  if (missing.length) fail(2, `${op} needs ${missing.map((key) => `--${key}`).join(' ')}`);
  for (const key of ['pr-id', 'id', 'parent-id']) {
    if (opts[key] !== undefined && !/^\d+$/.test(opts[key])) fail(2, `--${key} must be a number, got "${opts[key]}"`);
  }
  if (!/^[A-Za-z0-9-]+$/.test(org)) fail(2, `--org must be an organization name, got "${org}"`);
  if (opts.format !== undefined) {
    if (op !== 'comment-work-item') fail(2, `--format applies only to comment-work-item`);
    if (!['html', 'markdown'].includes(opts.format)) fail(2, `--format must be html or markdown, got "${opts.format}"`);
  }
  let body;
  if (opts['body-file']) {
    try { body = readFileSync(opts['body-file'], 'utf8'); } catch (e) { fail(2, `cannot read --body-file ${opts['body-file']}: ${e.message}`); }
  }
  const repoGuid = opts['repo-guid'];
  const prId = opts['pr-id'];
  const api = opts['api-version'] || DEFAULT_API;
  const orgBase = `https://${org}.visualstudio.com`;
  const projectBase = `${orgBase}/${pathSegment(project)}`;
  const reposBase = `${projectBase}/_apis/git/repositories`;
  const workItemsBase = `${projectBase}/_apis/wit/workitems`;
  const readBody = () => body;
  const webItemUrl = (id) => `${projectBase}/_workitems/edit/${id}`;
  const token = getToken(opts['resource-guid'] || DEFAULT_RESOURCE);

  switch (op) {
    case 'get-repo': {
      const r = await adoFetch(`${reposBase}/${pathSegment(opts['repo-name'])}?api-version=${api}`, token);
      output({ id: r.id, name: r.name, defaultBranch: r.defaultBranch }, opts.out);
      return;
    }
    case 'get-pr': {
      const r = await adoFetch(`${reposBase}/${repoGuid}/pullRequests/${prId}?includeWorkItemRefs=true&api-version=${api}`, token);
      output(r, opts.out || 'raw-pr.json');
      return;
    }
    case 'get-threads': {
      const r = await adoFetch(`${reposBase}/${repoGuid}/pullRequests/${prId}/threads?api-version=${api}`, token);
      output(Array.isArray(r.value) ? r.value : r, opts.out || 'raw-threads.json');
      return;
    }
    case 'post-comment': {
      const payload = { comments: [{ parentCommentId: 0, content: readBody(), commentType: 1 }], status: 1 };
      const r = await adoFetch(`${reposBase}/${repoGuid}/pullRequests/${prId}/threads?api-version=${api}`, token, { method: 'POST', body: JSON.stringify(payload) });
      output({ threadId: r.id, status: r.status, commentId: r.comments?.[0]?.id ?? null }, opts.out);
      return;
    }
    case 'list-prs': {
      const me = await adoFetch(`${orgBase}/_apis/connectionData`, token);
      const userId = me.authenticatedUser?.id;
      if (!userId) fail(4, `ADO did not report the signed-in user for org "${org}"`);
      const prs = [];
      for (let skip = 0; ; skip += 100) {
        const r = await adoFetch(`${reposBase}/${repoGuid}/pullrequests?searchCriteria.creatorId=${userId}&searchCriteria.status=active&$top=100&$skip=${skip}&api-version=${api}`, token);
        prs.push(...(r.value || []));
        if ((r.value || []).length < 100) break;
      }
      output(prs.map((p) => ({
        id: p.pullRequestId, title: p.title, created: p.creationDate, isDraft: !!p.isDraft,
        sourceBranch: stripHeads(p.sourceRefName), targetBranch: stripHeads(p.targetRefName),
      })), opts.out);
      return;
    }
    case 'create-pr': {
      const description = readBody();
      if (description.length > PR_DESCRIPTION_LIMIT) {
        fail(2, `the PR description is ${description.length} characters; ADO accepts at most ${PR_DESCRIPTION_LIMIT}. Shorten ${opts['body-file']}.`);
      }
      const payload = {
        sourceRefName: headsRef(opts.source), targetRefName: headsRef(opts.target),
        title: opts.title, description, isDraft: opts.draft === true,
      };
      const r = await adoFetch(`${reposBase}/${repoGuid}/pullrequests?api-version=${api}`, token, { method: 'POST', body: JSON.stringify(payload) });
      output({ id: r.pullRequestId, url: `${projectBase}/_git/${encodeURIComponent(r.repository?.name ?? repoGuid)}/pullrequest/${r.pullRequestId}` }, opts.out);
      return;
    }
    case 'get-work-item': {
      const id = opts.id;
      const item = await adoFetch(`${workItemsBase}/${id}?$expand=relations&api-version=${api}`, token);
      const comments = { comments: [] };
      let continuation = '';
      do {
        const page = await adoFetch(`${workItemsBase}/${id}/comments?$top=200${continuation ? `&continuationToken=${encodeURIComponent(continuation)}` : ''}&api-version=${COMMENTS_API}`, token);
        comments.comments.push(...(page.comments || []));
        continuation = page.continuationToken || '';
      } while (continuation);
      const fields = item.fields || {};
      const relations = item.relations || [];
      const parent = relations.find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse');
      output({
        id: item.id,
        url: webItemUrl(item.id),
        type: fields['System.WorkItemType'] ?? null,
        title: fields['System.Title'] ?? '',
        state: fields['System.State'] ?? null,
        areaPath: fields['System.AreaPath'] ?? null,
        description: fields['System.Description'] ?? '',
        reproSteps: fields['Microsoft.VSTS.TCM.ReproSteps'] ?? '',
        parentId: parent ? Number(parent.url.split('/').pop()) : null,
        attachments: relations.filter((r) => r.rel === 'AttachedFile').map((r) => ({ name: r.attributes?.name ?? null, url: r.url })),
        pullRequests: relations.filter((r) => r.rel === 'ArtifactLink' && /\/PullRequestId\//i.test(r.url)).map((r) => r.url),
        comments: (comments.comments || []).map((c) => ({ author: c.createdBy?.displayName ?? null, created: c.createdDate, text: c.text })),
      }, opts.out);
      return;
    }
    case 'create-work-item': {
      const bodyField = /^bug$/i.test(opts.type) ? 'Microsoft.VSTS.TCM.ReproSteps' : 'System.Description';
      const patch = [
        { op: 'add', path: '/fields/System.Title', value: opts.title },
        { op: 'add', path: `/fields/${bodyField}`, value: readBody() },
      ];
      if (opts['area-path']) patch.push({ op: 'add', path: '/fields/System.AreaPath', value: opts['area-path'] });
      if (opts['parent-id']) {
        patch.push({ op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${orgBase}/_apis/wit/workItems/${opts['parent-id']}` } });
      }
      const r = await adoFetch(`${workItemsBase}/$${encodeURIComponent(opts.type)}?api-version=${api}`, token,
        { method: 'POST', body: JSON.stringify(patch), headers: { 'Content-Type': 'application/json-patch+json' } });
      output({ id: r.id, url: webItemUrl(r.id) }, opts.out);
      return;
    }
    case 'comment-work-item': {
      // Without format the service stores the text as HTML, which is what every caller sent before --format existed.
      const format = opts.format === 'markdown' ? 'format=markdown&' : '';
      const r = await adoFetch(`${workItemsBase}/${opts.id}/comments?${format}api-version=${COMMENTS_API}`, token,
        { method: 'POST', body: JSON.stringify({ text: readBody() }) });
      output({ commentId: r.id }, opts.out);
      return;
    }
    case 'link-pr': {
      // The artifact link needs the PR's project and repository ids; the org-level route finds the PR by id alone.
      const pr = await adoFetch(`${orgBase}/_apis/git/pullrequests/${prId}?api-version=${api}`, token);
      const artifact = `vstfs:///Git/PullRequestId/${pr.repository.project.id}%2F${pr.repository.id}%2F${prId}`;
      const item = await adoFetch(`${workItemsBase}/${opts.id}?$expand=relations&api-version=${api}`, token);
      if ((item.relations || []).some((r) => r.url.toLowerCase() === artifact.toLowerCase())) {
        output({ linked: true, alreadyLinked: true }, opts.out);
        return;
      }
      const patch = [{ op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url: artifact, attributes: { name: 'Pull Request' } } }];
      await adoFetch(`${workItemsBase}/${opts.id}?api-version=${api}`, token,
        { method: 'PATCH', body: JSON.stringify(patch), headers: { 'Content-Type': 'application/json-patch+json' } });
      output({ linked: true, alreadyLinked: false }, opts.out);
      return;
    }
    default:
      fail(2, `unknown op "${op}"`);
  }
}

main().catch((e) => {
  if (e instanceof ExitError) { if (e.message) console.error(`ado-rest: ${e.message}`); process.exitCode = e.code; }
  else { console.error(`ado-rest: ${e.stack || e.message}`); process.exitCode = 1; }
});
