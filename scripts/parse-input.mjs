// Parse user input (URL or raw ID) into structured JSON.
// Usage: node scripts/parse-input.mjs "<input>"
// Output: JSON { type, id, org?, project?, owner?, repoName? }
// derive-repo-context.mjs imports parseInput() to read the repository a PR URL names.

import { pathToFileURL } from "node:url";
import { parseCli, UsageError } from "./cli-args.mjs";

const patterns = [
  // ADO PR: https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<id>
  {
    regex: /^https?:\/\/([^./@]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)/i,
    extract: (m) => ({ type: "pr", id: m[4], org: m[1], project: m[2], repoName: m[3] }),
  },
  // ADO PR (dev.azure.com): https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>
  {
    regex: /^https?:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)/i,
    extract: (m) => ({ type: "pr", id: m[4], org: m[1], project: m[2], repoName: m[3] }),
  },
  // GitHub PR: https://github.com/<owner>/<repo>/pull/<id>
  {
    regex: /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i,
    extract: (m) => ({ type: "pr", id: m[3], owner: m[1], repoName: m[2] }),
  },
  // GitHub Issue: https://github.com/<owner>/<repo>/issues/<id>
  {
    regex: /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)/i,
    extract: (m) => ({ type: "wi", id: m[3], owner: m[1], repoName: m[2] }),
  },
  // ADO WI: https://<org>.visualstudio.com/<project>/_workitems/edit/<id>
  {
    regex: /^https?:\/\/([^./@]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_workitems\/edit\/(\d+)/i,
    extract: (m) => ({ type: "wi", id: m[3], org: m[1], project: m[2] }),
  },
  // ADO WI (dev.azure.com): https://dev.azure.com/<org>/<project>/_workitems/edit/<id>
  {
    regex: /^https?:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_workitems\/edit\/(\d+)/i,
    extract: (m) => ({ type: "wi", id: m[3], org: m[1], project: m[2] }),
  },
];

// ICM matcher is consumer-overridable: set ICM_HOST_PATTERN to a regex fragment
// that matches your incident-management portal host (e.g. "portal\\.example\\.com").
// Upstream ships zero host knowledge; the consumer wires its host via env (commonly
// `terminal.integrated.env.*` in .vscode/settings.json or a workspace-local .env).
const icmHostPattern = process.env.ICM_HOST_PATTERN;
if (icmHostPattern) {
  patterns.push({
    regex: new RegExp(`^https?:\\/\\/${icmHostPattern}\\/.*\\/incidents\\/details\\/(\\d+)`, "i"),
    extract: (m) => ({ type: "icm", id: m[1] }),
  });
}

export function parseInput(input) {
  for (const { regex, extract } of patterns) {
    const match = input.match(regex);
    if (match) return extract(match);
  }
  // Raw number
  const numMatch = input.trim().match(/^(\d+)$/);
  if (numMatch) return { type: "unknown", id: numMatch[1] };
  return { type: "error", message: "Unrecognized input format" };
}

// Returns { input } or { problem }. The positional comes from the parser, so `-- <input>` works.
function cliInput(argv) {
  try {
    const [input] = parseCli(argv, { positionals: [0, 1] }).positionals;
    return input ? { input } : { problem: "No input provided" };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { problem: error.message };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { input, problem } = cliInput(process.argv.slice(2));
  if (problem) {
    console.error(JSON.stringify({ error: problem }));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(parseInput(input)));
  }
}