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
// repository and is never a mismatch.
//
// Exit codes: 0 ok | 1 missing remote URL | 3 the input names a different repository.

const input = process.argv[2];
const reviewInput = process.argv[3];

if (!input || !input.trim()) {
  console.error(JSON.stringify({ error: "No remote URL provided" }));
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
  // ADO legacy: https://<org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>
  {
    regex: /^https?:\/\/([^.]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)/i,
    extract: (m) => ({ platform: "ado", org: m[1], project: m[2], repoName: m[3] }),
  },
  // ADO SSH: git@ssh.dev.azure.com:v3/<org>/<project>/<repo>
  {
    regex: /^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)/i,
    extract: (m) => ({ platform: "ado", org: m[1], project: m[2], repoName: m[3] }),
  },
  // GitHub HTTPS: https://github.com/<owner>/<repo>
  {
    regex: /^https?:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+)/i,
    extract: (m) => ({ platform: "github", owner: m[1], repoName: m[2] }),
  },
  // GitHub SSH: git@github.com:<owner>/<repo>
  {
    regex: /^git@github\.com:([^/]+)\/([^/]+)/i,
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

// Only the PR URL forms pr-review accepts carry a repository: ADO and GitHub. The GitLab
// patterns are anchored to a bare repository URL and would misread a merge-request URL.
function inputRepository(text) {
  if (!text || !/^(https?:\/\/|git@)/i.test(text.trim())) return null;
  const parsed = parse(text.trim().replace(/[?#].*$/, ""));
  return parsed && (parsed.platform === "ado" || parsed.platform === "github") ? parsed : null;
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
  result = { platform: "unknown", message: "Unrecognized git remote host", remote: url };
}

const inputRepo = inputRepository(reviewInput);
if (inputRepo && !sameRepository(inputRepo, result)) {
  const name = (r) => r.platform === "ado" ? `${r.org}/${r.project}/${r.repoName}` : `${r.owner ?? ""}/${r.repoName ?? ""}`;
  result = {
    ...result,
    mismatch: true,
    inputRepo,
    message: `The review input names ${inputRepo.platform} repository ${name(inputRepo)}, but this checkout's remote is ${result.platform === "unknown" ? url : name(result)}. Derive mode reviews only the checkout it runs in: add a registry entry for that repository, or run the review from its checkout.`,
  };
  process.exitCode = 3;
}

console.log(JSON.stringify(result));
