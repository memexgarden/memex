// A failed release blocks the automatic ones. One open GitHub issue with the label
// `release-blocked` is the block, and closing it is the only way to end it.
// The pull request that fixes the failure closes it on its merge. See "A failed
// release blocks the automatic ones" in `docs/agents/release-pipeline.md`.

const BLOCK_LABEL = "release-blocked";
/** Notes in the text of the issue about what already happened. */
export const AGENT_STARTED = "<!-- release-fix-agent:started -->";
export const AGENT_MISSING = "<!-- release-fix-agent:missing -->";
export const NO_AGENT = "<!-- release-fix-agent:none -->";

const BOT = "github-actions";
const CONFIRMATION = "Confirm the start";
const BAD = new Set(["failure", "timed_out"]);

const runMarker = (runId) => `<!-- release-run:${runId} -->`;

const releaseRunUrl = (repository, runId) =>
  `https://github.com/${repository}/actions/runs/${runId}`;

/** @returns {(route: string, options?: { method?: string, body?: unknown }) => Promise<any>} */
export function githubApi({ token, fetchImpl = fetch }) {
  return async (route, { method = "GET", body } = {}) => {
    const response = await fetchImpl(`https://api.github.com/${route}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    // The path has no secret, and the answer stays out of the public log.
    if (!response.ok) {
      const error = new Error(
        `GitHub API ${method} ${route.split("?")[0]} failed (${response.status})`,
      );
      throw Object.assign(error, { status: response.status });
    }
    return response.json();
  };
}

const ISSUES = `query ($owner: String!, $name: String!, $label: String!) {
  repository(owner: $owner, name: $name) {
    issues(first: 30, labels: [$label], orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes {
        number
        state
        body
        createdAt
        author { __typename login }
        timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
          nodes {
            ... on ClosedEvent {
              closer {
                __typename
                ... on PullRequest {
                  baseRepository { nameWithOwner }
                  mergeCommit { oid }
                }
                ... on Commit { oid repository { nameWithOwner } }
              }
            }
          }
        }
      }
    }
  }
}`;

/** The commit of this repository that closed the issue, if one did. */
function closingCommit(issue, repository) {
  const closer = issue.timelineItems?.nodes?.at(-1)?.closer;
  const [sha, home] =
    closer?.__typename === "PullRequest"
      ? [closer.mergeCommit?.oid, closer.baseRepository?.nameWithOwner]
      : [closer?.oid, closer?.repository?.nameWithOwner];
  return home === repository && sha ? sha : null;
}

/** The block issues, newest first. An issue that a person wrote is none. */
async function readBlocks(api, repository) {
  const [owner, name] = repository.split("/");
  const { data, errors } = await api("graphql", {
    method: "POST",
    body: { query: ISSUES, variables: { owner, name, label: BLOCK_LABEL } },
  });
  // GraphQL reports an error with status 200. Without this check a failed read
  // would look like "no block".
  if (errors?.length || !data?.repository) {
    throw new Error("GitHub did not return the issues that block releases");
  }
  return data.repository.issues.nodes
    .filter(
      ({ author }) => author?.__typename === "Bot" && author.login === BOT,
    )
    .map((issue) => ({
      number: issue.number,
      open: issue.state === "OPEN",
      body: issue.body ?? "",
      createdAt: issue.createdAt,
      fixSha: issue.state === "OPEN" ? null : closingCommit(issue, repository),
    }));
}

/** The jobs that make a finished release run count as failed, or `null`. */
function failedJobs(run, jobs) {
  if (run.conclusion === "startup_failure") return [];
  const isConfirmation = ({ name }) => name.startsWith(CONFIRMATION);
  // A release that nobody approved, or that left the queue before that, did not
  // fail.
  const confirmed = jobs.some(
    (job) => isConfirmation(job) && job.conclusion === "success",
  );
  const failed = jobs.filter(
    (job) =>
      !isConfirmation(job) &&
      (BAD.has(job.conclusion) || (confirmed && job.conclusion === "cancelled")),
  );
  return failed.length > 0 ? failed : null;
}

/**
 * The newest finished release, when it failed and no issue names it yet.
 *
 * The check that finds it also records it. When it can't, its own release run
 * fails and is the next one to find, so a failure is never lost.
 */
async function findUnrecordedFailure(
  api,
  { repository, blocks, currentRunId = "" },
) {
  // A pull request can bring its own `release.yml`, so only dispatched runs count.
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/release.yml/runs?branch=main&event=workflow_dispatch&status=completed&per_page=30`,
  );
  for (const run of runs) {
    if (String(run.id) === currentRunId) continue;
    if (run.conclusion === "success") return null;
    if (blocks.some(({ body }) => body.includes(runMarker(run.id)))) {
      return null;
    }
    // `all` also returns a failure that a second attempt of the run hides.
    const { jobs } = await api(
      `repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    );
    const failed = failedJobs(run, jobs);
    if (failed) return { run, failed };
  }
  return null;
}

/** An agent can't help when a person cancelled the release. */
const needsAgent = ({ run, failed }) =>
  failed.length === 0 ||
  failed.some(({ conclusion }) => BAD.has(conclusion)) ||
  run.conclusion !== "cancelled";

function blockText({ repository, run, failed, agent }) {
  const names = failed.map(({ name }) => `\`${name.replaceAll("`", "'")}\``);
  return [
    runMarker(run.id),
    ...(agent ? [] : [NO_AGENT]),
    "> [!CAUTION]",
    "> **No automatic release starts while this issue is open.**",
    "",
    `- **Release run:** ${releaseRunUrl(repository, run.id)}`,
    `- **Failed:** ${names.join(", ") || "the run did not start"}`,
    ...(agent
      ? []
      : ["- Somebody cancelled this release, so no agent works on it."]),
    "",
    "## How releases start again",
    "",
    "Merge the fix with a line `Fixes #<number of this issue>` in the",
    "description of its pull request. The merge closes this issue. The next",
    "hourly release then starts by itself, on a commit that contains the fix.",
    "",
    "If nothing in the repository needs a fix, a maintainer closes this issue",
    "with a comment that says why.",
  ].join("\n");
}

/** Blocks releases with a new issue, or adds the run to the open one. */
export async function recordFailure(api, { repository, blocks, failure, owner }) {
  const { run } = failure;
  const open = blocks.find((block) => block.open);
  const issues = `repos/${repository}/issues`;
  if (open) {
    // A cancelled release needs no agent, but this failure can need one.
    const text = needsAgent(failure)
      ? open.body.replaceAll(NO_AGENT, "")
      : open.body;
    const body = `${text}\n${runMarker(run.id)}`;
    await api(`${issues}/${open.number}`, { method: "PATCH", body: { body } });
    await api(`${issues}/${open.number}/comments`, {
      method: "POST",
      body: {
        body: `Another release failed: ${releaseRunUrl(repository, run.id)}`,
      },
    });
    return { ...open, body };
  }
  try {
    await api(`repos/${repository}/labels`, {
      method: "POST",
      body: {
        name: BLOCK_LABEL,
        color: "b60205",
        description: "A failed release. No automatic release starts while it is open",
      },
    });
  } catch (error) {
    // 422: the label exists.
    if (error.status !== 422) throw error;
  }
  const body = blockText({ repository, ...failure, agent: needsAgent(failure) });
  const issue = await api(issues, {
    method: "POST",
    body: {
      title: "A failed release blocks the automatic releases",
      body,
      labels: [BLOCK_LABEL],
      ...(owner && { assignees: [owner] }),
    },
  });
  return {
    number: issue.number,
    open: true,
    body,
    createdAt: issue.created_at,
    fixSha: null,
  };
}

/** The merged fixes that a commit chosen by hand does not contain. */
export async function findMissingFixes(api, { repository, sha, fixShas }) {
  const missing = [];
  for (const fix of fixShas) {
    const { status } = await api(
      `repos/${repository}/compare/${fix}...${sha}`,
    );
    if (status !== "ahead" && status !== "identical") missing.push(fix);
  }
  return missing;
}

/**
 * Whether a release may start. `fixShas` are the merged fixes of earlier blocks:
 * the released commit must contain them, because the newest commit that passed CI
 * can still be older than the fix.
 *
 * @param {ReturnType<typeof githubApi>} api
 * @param {{ repository: string, currentRunId?: string }} options
 */
export async function readBlockState(api, { repository, currentRunId }) {
  const blocks = await readBlocks(api, repository);
  const failure = await findUnrecordedFailure(api, {
    repository,
    blocks,
    currentRunId,
  });
  return {
    blocks,
    failure,
    blocked: failure !== null || blocks.some(({ open }) => open),
    fixShas: blocks.flatMap(({ fixSha }) => (fixSha ? [fixSha] : [])),
  };
}
