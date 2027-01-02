/* oxlint-disable no-console -- CLI release script. */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const URGENT_LABEL = "urgent-extension";

// The label's own list is current. A search can miss a pull request that was
// merged seconds ago.
const QUERY = `query($owner: String!, $repo: String!, $label: String!) {
  repository(owner: $owner, name: $repo) {
    label(name: $label) {
      pullRequests(states: MERGED, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
        nodes { number mergeCommit { oid } }
      }
    }
  }
}`;

/** The pull requests that this release ships and the last one did not. */
export function selectUnshipped({ pullRequests, shippedSha, releaseSha, cwd }) {
  const range = shippedSha ? [releaseSha, `^${shippedSha}`] : [releaseSha];
  const commits = new Set(
    execFileSync("git", ["rev-list", ...range], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).split("\n"),
  );
  return pullRequests
    .filter(({ mergeCommit }) => commits.has(mergeCommit.oid))
    .map(({ number }) => number);
}

function readLabelled(repository) {
  const [owner, repo] = repository.split("/");
  const fields = { query: QUERY, owner, repo, label: URGENT_LABEL };
  const response = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "graphql",
        ...Object.entries(fields).flatMap(([key, value]) => [
          "-f",
          `${key}=${value}`,
        ]),
      ],
      { encoding: "utf8" },
    ),
  );
  return response.data.repository.label?.pullRequests.nodes ?? [];
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const ledger = JSON.parse(process.env.LEDGER);
  const urgent = selectUnshipped({
    pullRequests: readLabelled(process.env.GITHUB_REPOSITORY),
    shippedSha: ledger.extension?.sha,
    releaseSha: process.env.RELEASE_SHA,
  });
  console.log(`Urgent pull requests in this release: ${urgent.join(", ") || "none"}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `urgent=${urgent.length > 0}\n`);
  }
}
