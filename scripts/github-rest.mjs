#!/usr/bin/env node
// github-rest.mjs -- deterministic GitHub helper for the pr-review GitHub provider.
//
// Replaces the hand-written `gh` / `Invoke-RestMethod` recipes in providers/github.md for the
// core PR operations. Prefers the authenticated `gh` CLI; falls back to REST + GITHUB_TOKEN when
// `gh` is unavailable. One fixed code path instead of improvising each call.
//
// Usage:
//   node github-rest.mjs <op> --owner <o> --repo <r> [--host github.com] [--pr-id <id>] [opts]
//   (--pr-id is required by the PR ops below, but NOT by get-repo)
//
//   ops:
//     get-repo           -> {defaultBranch, repoNodeId, isPrivate, visibility}  (onboard-repo metadata)
//     get-pr             -> --out (default raw-pr.json)   PR object (selected fields)
//     get-threads        -> --out (default raw-threads.json)  { issueComments, reviewComments, reviews }
//     get-diff           -> --out (default diff.txt)      unified PR patch (text)
//     post-comment       --body-file <p>                 top-level PR comment (Conversation tab, NOT resolvable); prints {url}
//     post-review-comment --body-file <p>                file-anchored review comment (RESOLVABLE thread); prints {url,resolvable}
//                         [--commit-id <sha>] [--path <file>] [--pr-file raw-pr.json] [--diff-file diff.txt]
//                         Anchors to the PR head commit + first changed file (subject_type=file). Falls back
//                         to a plain issue comment if the anchor cannot be resolved or the POST is rejected.
//     list-prs                                           the authenticated user's open PRs: [{id,title,created,isDraft,sourceBranch,targetBranch}]
//
//   common opts: [--out <path>]
//
// Exit codes: 0 ok | 2 usage error | 3 auth (no gh and no GITHUB_TOKEN) | 4 call failed.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseCli, UsageError } from './cli-args.mjs';

const PR_FIELDS = 'number,title,body,author,headRefName,baseRefName,headRefOid,state,isDraft,createdAt,reviewRequests,reviews,additions,deletions,changedFiles,closingIssuesReferences';

class ExitError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
// Signal an exit WITHOUT process.exit(): a hard exit while undici's keep-alive socket is mid
// teardown trips a libuv assertion on Windows. Throw instead; the top-level catch sets exitCode.
function fail(code, msg) { throw new ExitError(code, msg); }

function parseArgs(argv) {
  const strings = ['owner', 'repo', 'host', 'pr-id', 'out', 'body-file', 'commit-id', 'path', 'pr-file', 'diff-file'];
  let parsed;
  try {
    parsed = parseCli(argv, {
      options: { ...Object.fromEntries(strings.map((name) => [name, { type: 'string' }])), help: { type: 'boolean' } },
      positionals: [0, 1],
    });
  } catch (error) {
    if (error instanceof UsageError) fail(2, error.message);
    throw error;
  }
  const opts = parsed.values;
  // Identifiers must be well formed before they reach gh or a REST URL.
  if (opts['pr-id'] !== undefined && !/^\d+$/.test(opts['pr-id'])) fail(2, `--pr-id must be a number, got "${opts['pr-id']}"`);
  for (const key of ['owner', 'repo', 'host']) {
    if (opts[key] !== undefined && !/^[A-Za-z0-9._-]+$/.test(opts[key])) fail(2, `--${key} has unexpected characters: "${opts[key]}"`);
  }
  if (opts['commit-id'] !== undefined && !/^[0-9a-f]{7,64}$/i.test(opts['commit-id'])) fail(2, `--commit-id must be a commit SHA, got "${opts['commit-id']}"`);
  return { op: parsed.positionals[0] ?? '', opts };
}

// gh runs without a shell, so a value such as a file path from the PR diff is never parsed as shell syntax.
function gh(args, opts = {}) {
  return execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...opts });
}

function ghAvailable() {
  try { gh(['auth', 'status'], { timeout: 15000 }); return true; }
  catch { return false; }
}

function ghToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try { return gh(['auth', 'token']).trim(); } catch { return ''; }
}

function apiBase(host) { return host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`; }

async function ghFetch(url, init = {}) {
  const t = ghToken();
  if (!t) fail(3, 'no GitHub credential: set GITHUB_TOKEN or run `gh auth login`.');
  let res;
  try {
    res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', ...(init.headers || {}) } });
  } catch (e) { return fail(4, `network error calling GitHub: ${e.message}. URL: ${url}`); }
  const text = await res.text();
  if (!res.ok) return fail(4, `HTTP ${res.status} from GitHub. URL: ${url}\n${text.slice(0, 800)}`);
  try { return JSON.parse(text); } catch { return text; }
}

function output(obj, outPath, isText = false) {
  const data = isText ? String(obj) : `${JSON.stringify(obj, null, 2)}\n`;
  if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, data); console.error(`github-rest: wrote ${outPath}`); }
  else process.stdout.write(data.endsWith('\n') ? data : `${data}\n`);
}

function readJsonFile(p) { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }

// First real file the PR patch touches (skip `+++ /dev/null` deletion hunks) -- the anchor for a file-level review comment.
function firstChangedFile(diffText) { const m = /^\+\+\+ b\/(.+)$/m.exec(diffText); return m ? m[1].trim() : ''; }

async function main() {
  const { op, opts } = parseArgs(process.argv.slice(2));
  if (!op || op === 'help' || opts.help) fail(op ? 0 : 2, 'ops: get-repo | get-pr | get-threads | get-diff | post-comment | post-review-comment | list-prs (see header for args)');

  const owner = opts.owner;
  const repo = opts.repo;
  const host = opts.host || 'github.com';
  const prId = opts['pr-id'];
  if (!owner || !repo) fail(2, `${op} needs --owner and --repo`);
  const repoFlag = host === 'github.com' ? `${owner}/${repo}` : `${host}/${owner}/${repo}`;
  const useGh = ghAvailable();
  const ghApi = (apiPath, ...rest) => gh(['api', ...(host === 'github.com' ? [] : ['--hostname', host]), apiPath, ...rest]);

  // Plain top-level PR comment (Conversation tab) -- NOT resolvable. Shared by `post-comment` and used as
  // the `post-review-comment` fallback so posting never silently fails when a resolvable anchor is unavailable.
  const postIssueComment = async (bodyFile) => {
    if (useGh) {
      const out = gh(['pr', 'comment', prId, '--repo', repoFlag, '--body-file', bodyFile]).trim();
      return { url: out.split(/\s+/).pop() || out };
    }
    const body = readFileSync(bodyFile, 'utf8');
    const r = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}/issues/${prId}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    return { id: r.id, url: r.html_url };
  };

  switch (op) {
    case 'get-repo': {
      let defaultBranch;
      let repoNodeId;
      let isPrivate;
      let visibility;
      // Host-aware gh availability: repo metadata for a GHES host must not hinge on
      // github.com auth (nor vice-versa). Prefer gh only when it is authed for THIS
      // host; on any gh failure fall back to REST + GITHUB_TOKEN.
      let viaGh = false;
      try { gh(['auth', 'status', '--hostname', host], { timeout: 15000 }); viaGh = true; } catch { viaGh = false; }
      if (viaGh) {
        try {
          const r = JSON.parse(gh(['repo', 'view', repoFlag, '--json', 'id,defaultBranchRef,isPrivate,visibility']));
          defaultBranch = r.defaultBranchRef && r.defaultBranchRef.name;
          repoNodeId = r.id;
          isPrivate = r.isPrivate;
          visibility = r.visibility;
        } catch {
          // gh authed for this host but the call still failed -> fall back to REST.
          viaGh = false;
        }
      }
      if (!viaGh) {
        const r = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}`);
        defaultBranch = r.default_branch;
        repoNodeId = r.node_id;
        isPrivate = r.private;
        visibility = r.visibility;
      }
      output({ defaultBranch, repoNodeId, isPrivate, visibility }, opts.out);
      return;
    }
    case 'get-pr': {
      if (!prId) fail(2, 'get-pr needs --pr-id');
      let pr;
      if (useGh) {
        pr = JSON.parse(gh(['pr', 'view', prId, '--repo', repoFlag, '--json', PR_FIELDS]));
        // Only who reviewed and how feeds the reviewers list. Review bodies are prior PR comments:
        // Step 2 reads those through get-threads, and clean mode must not get them here instead.
        if (Array.isArray(pr.reviews)) pr.reviews = pr.reviews.map(({ author, state }) => ({ author: { login: author?.login }, state }));
      } else {
        pr = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}/pulls/${prId}`);
      }
      output(pr, opts.out || 'raw-pr.json');
      return;
    }
    case 'get-threads': {
      if (!prId) fail(2, 'get-threads needs --pr-id');
      // Each list is paged (30 items by default); a heavily iterated PR has more than one page.
      const listAll = async (apiPath) => {
        const all = [];
        for (let page = 1; ; page++) {
          const paged = `${apiPath}?per_page=100&page=${page}`;
          const batch = useGh ? JSON.parse(ghApi(paged)) : await ghFetch(`${apiBase(host)}/${paged}`);
          if (!Array.isArray(batch)) fail(4, `expected a list from ${apiPath}`);
          all.push(...batch);
          if (batch.length < 100) return all;
        }
      };
      const issueComments = await listAll(`repos/${owner}/${repo}/issues/${prId}/comments`);
      const reviewComments = await listAll(`repos/${owner}/${repo}/pulls/${prId}/comments`);
      const reviews = await listAll(`repos/${owner}/${repo}/pulls/${prId}/reviews`);
      output({ issueComments, reviewComments, reviews }, opts.out || 'raw-threads.json');
      return;
    }
    case 'get-diff': {
      if (!prId) fail(2, 'get-diff needs --pr-id');
      let diff;
      if (useGh) diff = gh(['pr', 'diff', prId, '--repo', repoFlag]);
      else diff = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}/pulls/${prId}`, { headers: { Accept: 'application/vnd.github.v3.diff' } });
      output(diff, opts.out || 'diff.txt', true);
      return;
    }
    case 'post-comment': {
      const bodyFile = opts['body-file'];
      if (!prId || !bodyFile) fail(2, 'post-comment needs --pr-id --body-file');
      output(await postIssueComment(bodyFile), opts.out);
      return;
    }
    case 'post-review-comment': {
      const bodyFile = opts['body-file'];
      if (!prId || !bodyFile) fail(2, 'post-review-comment needs --pr-id --body-file');
      // A file-level review comment (subject_type=file) is the ONLY GitHub comment surface that produces a
      // RESOLVABLE conversation thread. Anchor it to the PR head commit + the first changed file in the diff.
      let commitId = opts['commit-id'] || '';
      if (!commitId) {
        const pr = readJsonFile(opts['pr-file'] || 'raw-pr.json');
        commitId = (pr && (pr.headRefOid || pr.headSha)) || '';
      }
      let filePath = opts.path || '';
      if (!filePath) {
        const diffFile = opts['diff-file'] || 'diff.txt';
        if (existsSync(diffFile)) filePath = firstChangedFile(readFileSync(diffFile, 'utf8'));
      }
      // Never silently fail to post: if the anchor cannot be resolved, fall back to a (non-resolvable) issue comment.
      if (!commitId || !filePath) {
        const r = await postIssueComment(bodyFile);
        output({ ...r, resolvable: false, fellBackToIssueComment: true, reason: commitId ? 'no changed file resolved from diff' : 'no head commit resolved from --pr-file' }, opts.out);
        return;
      }
      try {
        let r;
        if (useGh) {
          r = JSON.parse(ghApi(`repos/${owner}/${repo}/pulls/${prId}/comments`, '-X', 'POST', '-f', `commit_id=${commitId}`, '-f', `path=${filePath}`, '-f', 'subject_type=file', '-F', `body=@${bodyFile}`));
        } else {
          const body = readFileSync(bodyFile, 'utf8');
          r = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}/pulls/${prId}/comments`, { method: 'POST', body: JSON.stringify({ body, commit_id: commitId, path: filePath, subject_type: 'file' }) });
        }
        output({ id: r.id, url: r.html_url, resolvable: true, path: filePath }, opts.out);
      } catch (e) {
        // Anchor rejected (commit not part of the PR, path not in the diff, etc.) -> fall back to issue comment.
        const r = await postIssueComment(bodyFile);
        output({ ...r, resolvable: false, fellBackToIssueComment: true, reason: `review-comment POST failed: ${e.message}` }, opts.out);
      }
      return;
    }
    case 'list-prs': {
      let prs;
      if (useGh) {
        prs = JSON.parse(gh(['pr', 'list', '--repo', repoFlag, '--author', '@me', '--state', 'open', '--limit', '1000', '--json', 'number,title,createdAt,isDraft,headRefName,baseRefName']))
          .map((p) => ({ id: p.number, title: p.title, created: p.createdAt, isDraft: p.isDraft, sourceBranch: p.headRefName, targetBranch: p.baseRefName }));
      } else {
        const me = await ghFetch(`${apiBase(host)}/user`);
        const open = [];
        for (let page = 1; ; page++) {
          const batch = await ghFetch(`${apiBase(host)}/repos/${owner}/${repo}/pulls?state=open&per_page=100&page=${page}`);
          open.push(...batch);
          if (batch.length < 100) break;
        }
        prs = open.filter((p) => p.user?.login === me.login)
          .map((p) => ({ id: p.number, title: p.title, created: p.created_at, isDraft: !!p.draft, sourceBranch: p.head?.ref, targetBranch: p.base?.ref }));
      }
      output(prs, opts.out);
      return;
    }
    default:
      fail(2, `unknown op "${op}". One of: get-repo | get-pr | get-threads | get-diff | post-comment | post-review-comment | list-prs`);
  }
}

main().catch((e) => {
  if (e instanceof ExitError) { if (e.message) console.error(`github-rest: ${e.message}`); process.exitCode = e.code; }
  else { console.error(`github-rest: ${e.stack || e.message}`); process.exitCode = 1; }
});
