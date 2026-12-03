// Derive repo context from a git remote URL (registry-less / derive-fallback path).
// Usage: node scripts/derive-repo-context.mjs "<git remote url>" ["<review input>"]
//   e.g. node scripts/derive-repo-context.mjs "$(git remote get-url origin)" "<PR URL or id>"
// Output: JSON { platform, org?, project?, owner?, repoName }
//   platform: "ado" | "github" | "gitlab" | "unknown"
//   ADO    -> { platform:"ado", org, project, repoName }
//   GitHub -> { platform:"github", owner, repoName }
//   GitLab -> { platform:"gitlab", owner, repoName }   (owner = full namespace path)
//
// Pure URL parser (no git/network calls) so it stays testable and bundlable into a
// plugin. The caller feeds the output of `git remote get-url origin`. When no entry
// in the consumer registry matches the repo, pr-review uses this to build the same
// repo-context shape a registry entry would have provided.
//
// The optional second argument is the review input as the user gave it. When it is a
// URL naming a repository, that repository must be the one the remote names; derive
// mode can only review the checkout it runs in. On a mismatch the output adds
// { mismatch: true, inputRepo, message } and the exit code is 3. A bare id names no
// repository, and an unrecognized remote has no identity to compare, so neither is a mismatch.
//
// Exit codes: 0 ok | 1 missing remote URL or bad usage | 3 the input names a different repository.

import { parseCli, UsageError } from "./cli-args.mjs";
import { parseInput } from "./parse-input.mjs";

let input;
let reviewInput;
try {
  [input, reviewInput] = parseCli(process.argv.slice(2), { positionals: [0, 2] }).positionals;
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(JSON.stringify({ error: error.message }));
  process.exit(1);
}

if (!input || !input.trim()) {
  console.error(JSON.stringify({ error: "No remote URL provided" }));
  process.exit(1);
}

// Windows PowerShell 5.1 drops an empty "$(git remote get-url origin)" argument, which shifts
// the PR URL into the remote slot. A PR URL is never a remote, so treat it as a missing one.
if (parseInput(input.trim()).type === "pr") {
  console.error(JSON.stringify({ error: "No remote URL provided: the first argument is a PR URL. Does this checkout have an origin remote?" }));
  process.exit(1);
}

// Strip a trailing ".git" and surrounding whitespace.
const url = input.trim().replace(/\.git$/i, "");

const patterns = [
  // ADO (dev.azure.com, optional "<org>@" userinfo): https://[<org>@]dev.azure.com/<org>/<project>/_git/<repo>
  {
    regex: /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)/i,
    extract: (m) => ({ platform: "ado", org: m[1], project: m[2], repoName: m[3] }),
  },
  // ADO legacy (optional userinfo): https://[<user>@]<org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>
  {
    regex: /^https?:\/\/(?:[^@/]+@)?([^.@/]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)/i,
    extract: (m) => ({ platform: "ado", org: m[1], project: m[2], repoName: m[3] }),
  },
  // ADO SSH: git@ssh.dev.azure.com:v3/<org>/<project>/<repo> or ssh://git@ssh.dev.azure.com[:port]/v3/<org>/<project>/<repo>
  {
    regex: /^(?:git@ssh\.dev\.azure\.com:|ssh:\/\/git@ssh\.dev\.azure\.com(?::\d+)?\/)v3\/([^/]+)\/([^/]+)\/([^/]+)/i,
    extract: (m) => ({ platform: "ado", org: m[1], project: m[2], repoName: m[3] }),
  },
  // GitHub HTTPS: https://github.com/<owner>/<repo>
  {
    regex: /^https?:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+)/i,
    extract: (m) => ({ platform: "github", owner: m[1], repoName: m[2] }),
  },
  // GitHub SSH: git@github.com:<owner>/<repo> or ssh://git@github.com[:port]/<owner>/<repo>
  {
    regex: /^(?:git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([^/]+)\/([^/]+)/i,
    extract: (m) => ({ platform: "github", owner: m[1], repoName: m[2] }),
  },
  // GitLab HTTPS (owner may be a nested group path): https://gitlab.com/<group/.../subgroup>/<repo>
  {
    regex: /^https?:\/\/(?:[^@/]+@)?gitlab\.com\/(.+)\/([^/]+)$/i,
    extract: (m) => ({ platform: "gitlab", owner: m[1], repoName: m[2] }),
  },
  // GitLab SSH: git@gitlab.com:<group/.../subgroup>/<repo>
  {
    regex: /^git@gitlab\.com:(.+)\/([^/]+)$/i,
    extract: (m) => ({ platform: "gitlab", owner: m[1], repoName: m[2] }),
  },
];

function parse(text) {
  for (const { regex, extract } of patterns) {
    const match = text.match(regex);
    if (match) return extract(match);
  }
  return null;
}

// The repository a PR URL names, read by the same parser Step 1 uses. A bare id, an issue or
// work-item URL and an unrecognized input name none.
function inputRepository(text) {
  if (!text || !text.trim()) return null;
  const parsed = parseInput(text.trim());
  if (parsed.type !== "pr") return null;
  return parsed.owner
    ? { platform: "github", owner: parsed.owner, repoName: parsed.repoName }
    : { platform: "ado", org: parsed.org, project: parsed.project, repoName: parsed.repoName };
}

function normalize(value) {
  let text = value ?? "";
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep the raw segment when it is not valid percent-encoding.
  }
  return text.toLowerCase();
}

function sameRepository(a, b) {
  const keys = a.platform === "ado" ? ["org", "project", "repoName"] : ["owner", "repoName"];
  return a.platform === b.platform && keys.every((key) => normalize(a[key]) === normalize(b[key]));
}

let result = parse(url);

if (!result) {
  // Output is shown to the caller; never echo credentials embedded in an HTTPS remote.
  result = { platform: "unknown", message: "Unrecognized git remote host", remote: url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1") };
}

// An unrecognized remote names no comparable repository; Step 0 resolves it from
// .github/pr-review.json or stops on its own.
const inputRepo = result.platform === "unknown" ? null : inputRepository(reviewInput);
if (inputRepo && !sameRepository(inputRepo, result)) {
  const name = (r) => r.platform === "ado" ? `${r.org}/${r.project}/${r.repoName}` : `${r.owner}/${r.repoName}`;
  result = {
    ...result,
    mismatch: true,
    inputRepo,
    message: `The review input names ${inputRepo.platform} repository ${name(inputRepo)}, but this checkout's remote is ${result.platform} repository ${name(result)}. Derive mode reviews only the checkout it runs in: add a registry entry for that repository, or run the review from its checkout. If this repository was renamed or transferred, update the remote with git remote set-url origin <new URL>.`,
  };
  process.exitCode = 3;
}

console.log(JSON.stringify(result));
