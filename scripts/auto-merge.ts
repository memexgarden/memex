import { callApi, isMaintainer, readEvent } from "./agent-review-shared.ts";
import type { ReviewEvent } from "./agent-review-types.ts";

const currentPull = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id state isDraft isCrossRepository baseRefName headRefOid author { login }
      title body
      isMergeQueueEnabled isInMergeQueue autoMergeRequest { enabledAt }
    }
  }
}`;

const requestMerge = `mutation($id: ID!, $head: GitObjectID!) {
  enablePullRequestAutoMerge(input: {pullRequestId: $id, expectedHeadOid: $head}) {
    pullRequest { isInMergeQueue autoMergeRequest { enabledAt } }
  }
}`;

interface MergeStatus {
  isInMergeQueue: boolean;
  autoMergeRequest: { enabledAt: string } | null;
}

interface CurrentPull extends MergeStatus {
  id: string;
  state: string;
  title: string;
  body: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefOid: string;
  author: { login: string } | null;
  isMergeQueueEnabled: boolean;
}

function graphql(query: string, variables: Record<string, string | number>) {
  const response = callApi<{ data: unknown; errors?: unknown[] }>({
    method: "POST",
    route: "graphql",
    body: { query, variables },
  });
  if (!response?.data || response.errors?.length) {
    throw new Error("GitHub did not complete the auto-merge operation.");
  }
  return response.data;
}

export function autoMerge(event: ReviewEvent, api = graphql): string {
  const { pull_request: pull, repository } = event;
  if (
    pull.draft !== false ||
    pull.head.repo?.full_name !== repository.full_name ||
    !isMaintainer(pull.user.login)
  ) {
    return "Only ready PRs from maintainers in this repository qualify.";
  }

  // The PR can change between the event and the start of this job.
  const [owner, name] = repository.full_name.split("/");
  const result = api(currentPull, { owner, name, number: pull.number }) as {
    repository: { pullRequest: CurrentPull };
  };
  const current = result.repository.pullRequest;
  if (
    current.state !== "OPEN" ||
    current.isDraft !== false ||
    current.isCrossRepository !== false ||
    current.baseRefName !== "main" ||
    current.author?.login !== pull.user.login ||
    current.title !== pull.title ||
    current.body !== (pull.body ?? "") ||
    current.headRefOid !== pull.head.sha
  ) {
    return "The PR no longer matches the ready event.";
  }
  if (!current.isMergeQueueEnabled) {
    return "The base branch does not use a merge queue.";
  }
  if (current.isInMergeQueue || current.autoMergeRequest) {
    return "The PR is already queued or waiting for checks.";
  }

  const response = api(requestMerge, {
    id: current.id,
    head: pull.head.sha,
  }) as {
    enablePullRequestAutoMerge: { pullRequest: MergeStatus };
  };
  const updated = response.enablePullRequestAutoMerge.pullRequest;
  if (!updated.isInMergeQueue && !updated.autoMergeRequest) {
    throw new Error("GitHub did not confirm the merge request.");
  }
  return updated.isInMergeQueue
    ? "Added to the merge queue."
    : "Auto-merge enabled.";
}

if (import.meta.main) {
  console.log(autoMerge(readEvent()));
}
