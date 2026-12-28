import { DEPENDENCY_BOTS } from "../agent-review-constants.ts";
import { callApi, readOne, requireEnv } from "../agent-review-shared.ts";
import type { PullRequest } from "../agent-review-types.ts";
import { pullRequestIntent } from "../pr-intent.ts";
import { hasSignOff } from "../queued-review.ts";

interface Entry {
  headRefOid: string;
  mergeQueueEntry: { enqueuer: { __typename: string } | null } | null;
}

type QueuedPull = PullRequest & { state: string; base: { ref: string } };

function checkQueuedPull(
  repository: string,
  queuedHead: string,
  entry: Entry,
  pull: QueuedPull,
  requireIntent: boolean,
) {
  const actor = entry.mergeQueueEntry?.enqueuer?.__typename;
  if (
    !actor ||
    pull.state !== "open" ||
    pull.draft !== false ||
    pull.base.ref !== "main" ||
    entry.headRefOid !== queuedHead ||
    pull.head.sha !== queuedHead
  ) {
    throw new Error("The queue entry no longer matches an open, ready PR.");
  }
  if (
    requireIntent &&
    !DEPENDENCY_BOTS.has(pull.user.login) &&
    !pullRequestIntent(pull.body ?? null)
  ) {
    throw new Error("The queued PR needs an Intent section.");
  }
  if (actor !== "User" && !hasSignOff(repository, pull)) {
    throw new Error(
      "The queued PR no longer has a matching maintainer review.",
    );
  }
}

function main() {
  const repository = requireEnv("GITHUB_REPOSITORY");
  const [owner, name] = repository.split("/");
  const number = Number(
    /^gh-readonly-queue\/main\/pr-(\d+)-/.exec(
      requireEnv("GITHUB_REF_NAME"),
    )?.[1],
  );
  if (!number) throw new Error("Expected a main queue branch.");
  const result = callApi<{
    data: { repository: { pullRequest: Entry } };
    errors?: unknown[];
  }>({
    method: "POST",
    route: "graphql",
    body: {
      query: `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            headRefOid mergeQueueEntry { enqueuer { __typename } }
          }
        }
      }`,
      variables: { owner, name, number },
    },
  });
  if (!result?.data || result.errors?.length)
    throw new Error("Could not read the queue entry.");
  // The main queue uses merge commits. The second parent is the PR head.
  checkQueuedPull(
    repository,
    requireEnv("QUEUED_HEAD"),
    result.data.repository.pullRequest,
    readOne<QueuedPull>(`repos/${repository}/pulls/${number}`),
    process.env.PR_INTENT?.toLowerCase() !== "off",
  );
}

main();
