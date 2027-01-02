// Puts the shipped pull request of this branch in the merge queue, and fails
// when it does not get there. `pnpm run pr:ship` and `pnpm run pr:push` end
// with this step. `pnpm run pr:queue` runs it alone.
// The template has a simpler step in `merge-queue.ts`, without the migration
// order. It stays off here, because `scripts/pr-ship.project.json` is missing.
//
// GitHub never queued a pull request whose auto-merge a workflow requested
// with GITHUB_TOKEN. So this step makes the request with the login of `gh`,
// and also replaces the request of a workflow.
//
// Another pull request can enter the queue first between the check of the
// migration order and the entry. So the order is checked again in the queue. A
// problem stops new requests and is reported. An entry or a merge request that
// GitHub has already stays, because a person decides about it.
import { setTimeout as sleep } from "node:timers/promises";
import { callApi, errorMessage, readOne } from "./agent-review-shared.ts";
import type { PullRequest } from "./agent-review-types.ts";
import {
  migrationProblem,
  ORDER_QUERY,
  type OrderPage,
} from "./migration-order.ts";
import { publishedPull, repository } from "./pr-remote.ts";
import { hasSignOff } from "./queued-review.ts";
import { fail, git } from "./template-files.ts";

const POLL_MS = 5000;
// After a passed Draft CI, the checks of a ready PR take about a minute. After
// `--local` they take longer, so then the result is "waiting".
const LIMIT_MS = 5 * 60 * 1000;

const queries = {
  read: `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      viewerPermission
      pullRequest(number: $number) {
        id state isDraft headRefOid mergeStateStatus
        isMergeQueueEnabled isInMergeQueue
        autoMergeRequest { enabledBy { __typename } }
      }
    }
  }`,
  enqueue: `mutation($id: ID!, $head: GitObjectID!) {
    enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head}) {
      mergeQueueEntry { position }
    }
  }`,
  request: `mutation($id: ID!, $head: GitObjectID!) {
    enablePullRequestAutoMerge(input: {pullRequestId: $id, expectedHeadOid: $head}) {
      clientMutationId
    }
  }`,
  withdraw: `mutation($id: ID!) {
    disablePullRequestAutoMerge(input: {pullRequestId: $id}) {
      clientMutationId
    }
  }`,
};

export interface QueueState {
  repository: {
    viewerPermission: string | null;
    pullRequest: {
      id: string;
      state: string;
      isDraft: boolean;
      headRefOid: string;
      mergeStateStatus: string;
      isMergeQueueEnabled: boolean;
      isInMergeQueue: boolean;
      autoMergeRequest: { enabledBy: { __typename: string } | null } | null;
    };
  };
}

export interface QueueResult {
  // "unverified": GitHub has an entry or a merge request, but the migration
  // order is wrong or unknown.
  status: "done" | "waiting" | "unverified";
  message: string;
}

export interface QueueApi {
  read: () => QueueState;
  signedOff: (head: string) => boolean;
  migrationProblem: (head: string) => string | undefined;
  write: (
    action: "enqueue" | "request" | "withdraw",
    variables: { id: string; head?: string },
  ) => void;
  wait: () => Promise<unknown>;
}

const CAN_MERGE = ["ADMIN", "MAINTAIN", "WRITE"];
const CHECKS_PASSED = ["CLEAN", "HAS_HOOKS", "UNSTABLE"];

const done = (message: string): QueueResult => ({ status: "done", message });

/** Throws when the pull request cannot get into the queue as it is. */
export async function enterMergeQueue({
  head,
  api,
  attempts = LIMIT_MS / POLL_MS,
}: {
  head: string;
  api: QueueApi;
  attempts?: number;
}): Promise<QueueResult> {
  let reason = "";
  // The last known state: a person requested the merge, and GitHub adds the
  // pull request to the queue when its checks pass.
  let requested = false;
  let queued = false;
  let hasRequest = false;
  let orderUnread = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) {
      await api.wait();
    }
    let repo: QueueState["repository"];
    try {
      repo = api.read().repository;
    } catch (error) {
      if (!requested && !queued) {
        reason = errorMessage(error);
      }
      continue;
    }
    const pull = repo.pullRequest;
    if (!pull.isMergeQueueEnabled) {
      return done(
        "The base branch has no merge queue, so nothing was requested.",
      );
    }
    if (!CAN_MERGE.includes(repo.viewerPermission ?? "")) {
      return done(
        "Your gh login cannot merge here. A maintainer adds the pull request to the merge queue.",
      );
    }
    if (pull.headRefOid !== head) {
      // GitHub can show the previous commit for some seconds after a push.
      reason = `GitHub shows ${pull.headRefOid}, not the pushed commit ${head}.`;
      continue;
    }
    if (pull.state === "MERGED") {
      return done("The pull request is merged.");
    }
    if (pull.state !== "OPEN" || pull.isDraft) {
      throw new Error("The pull request is closed or a draft.");
    }
    queued = pull.isInMergeQueue;
    if (!queued && pull.mergeStateStatus === "DIRTY") {
      throw new Error("The pull request has a conflict with its base branch.");
    }
    hasRequest = Boolean(pull.autoMergeRequest);
    requested = pull.autoMergeRequest?.enabledBy?.__typename === "User";
    const passed = CHECKS_PASSED.includes(pull.mergeStateStatus);
    // Waiting on checks cannot enter the queue yet. Read the migration trees
    // again before a write, on entry, or on the final confirmation.
    if (!queued && requested && !passed && attempt < attempts) {
      reason = "";
      continue;
    }
    let problem: string | undefined;
    try {
      problem = api.migrationProblem(head);
      orderUnread = "";
    } catch (error) {
      orderUnread = `The migration order could not be checked: ${errorMessage(error)}`;
      continue;
    }
    if (problem) {
      if (!queued && !pull.autoMergeRequest) {
        throw new Error(problem);
      }
      const held = queued
        ? "It is in the merge queue and will fail there."
        : "GitHub still has a merge request for it, and it would fail in the queue.";
      return { status: "unverified", message: `${problem}\n${held}` };
    }
    if (queued) {
      return done("The pull request is in the merge queue.");
    }
    if (requested && !passed) {
      reason = "";
      continue;
    }
    // No write follows the last read, because nothing would confirm it.
    if (attempt === attempts) {
      continue;
    }
    // The queue does not verify the review of an entry that a person adds.
    let signedOff: boolean;
    try {
      signedOff = api.signedOff(head);
    } catch (error) {
      reason = errorMessage(error);
      continue;
    }
    if (!signedOff) {
      throw new Error(
        "No maintainer sign-off counts for this commit and merge base.",
      );
    }
    try {
      if (passed) {
        api.write("enqueue", { id: pull.id, head });
        reason = "GitHub accepted the entry, but does not show it.";
      } else {
        if (pull.autoMergeRequest) {
          api.write("withdraw", { id: pull.id });
        }
        api.write("request", { id: pull.id, head });
        reason = "";
      }
    } catch (error) {
      // The state can change between the read and the write. Read it again.
      reason = errorMessage(error);
    }
  }
  if (queued || (hasRequest && orderUnread)) {
    return {
      status: "unverified",
      message: queued
        ? `It is in the merge queue. ${orderUnread}`
        : `GitHub still has a merge request. ${orderUnread}`,
    };
  }
  if (requested && !reason) {
    return {
      status: "waiting",
      message:
        `The merge is requested. GitHub adds the pull request to the queue after its required checks pass. ${orderUnread}`.trim(),
    };
  }
  throw new Error(
    orderUnread || reason || "The required checks have not all passed.",
  );
}

function graphql<Data>(query: string, variables: object) {
  const response = callApi<{ data?: Data; errors?: unknown[] }>({
    method: "POST",
    route: "graphql",
    body: { query, variables },
  });
  if (!response?.data || response.errors?.length) {
    throw new Error(
      `GitHub refused the request: ${JSON.stringify(response?.errors)}`,
    );
  }
  return response.data;
}

const problemAt = (head: string, number: () => number) =>
  migrationProblem({
    root: process.cwd(),
    head,
    number,
    readPage: (after) =>
      graphql<OrderPage>(ORDER_QUERY, { ...ownerAndName(), after }),
  });

const ownerAndName = () => {
  const { owner, name } = repository();
  return { owner, name };
};

/** Stops a publication that the merge queue would refuse. */
export function requireMigrationOrder() {
  const head = git({ root: process.cwd(), args: ["rev-parse", "HEAD"] }).stdout;
  let problem: string | undefined;
  try {
    problem = problemAt(head, () => publishedPull().number);
  } catch (error) {
    fail(`The migration order could not be checked: ${errorMessage(error)}`);
  }
  if (problem) {
    fail(problem);
  }
}

function githubApi(number: number): QueueApi {
  const { owner, name } = ownerAndName();
  return {
    read: () => graphql<QueueState>(queries.read, { owner, name, number }),
    signedOff: (head) => {
      const pull = readOne<PullRequest>(
        `repos/${owner}/${name}/pulls/${number}`,
      );
      if (pull.head.sha !== head) {
        throw new Error(`GitHub shows ${pull.head.sha}, not ${head}.`);
      }
      const { value } = readOne<{ value: string }>(
        `repos/${owner}/${name}/actions/variables/TEMPLATE_MAINTAINERS`,
      );
      return hasSignOff(`${owner}/${name}`, pull, {
        ...process.env,
        TEMPLATE_MAINTAINERS: value,
      });
    },
    migrationProblem: (head) => problemAt(head, () => number),
    write: (action, variables) => void graphql(queries[action], variables),
    wait: () => sleep(POLL_MS),
  };
}

export async function queueShippedPull() {
  const root = process.cwd();
  const pull = publishedPull();
  const branch = git({ root, args: ["branch", "--show-current"] }).stdout;
  // The pushed commit. A later local commit is not part of the pull request.
  const [head = ""] = git({
    root,
    args: ["ls-remote", "origin", `refs/heads/${branch}`],
  }).stdout.split("\t");
  console.log("Waiting until the pull request is in the merge queue.");
  let result: QueueResult;
  try {
    result = await enterMergeQueue({ head, api: githubApi(pull.number) });
  } catch (error) {
    fail(
      `NOT IN THE MERGE QUEUE: ${pull.html_url} will not merge. ${errorMessage(error)}\nCorrect the cause, then run pnpm run pr:queue.`,
    );
  }
  if (result.status === "unverified") {
    fail(
      `MIGRATION ORDER WRONG OR NOT CHECKED: ${pull.html_url}. ${result.message}\nCorrect the cause, then run pnpm run pr:queue.`,
    );
  }
  if (result.status === "waiting") {
    console.log(
      `NOT YET IN THE MERGE QUEUE: ${pull.html_url}. ${result.message}\nWait for any checks that still run, then confirm it with pnpm run pr:queue.`,
    );
    process.exit(3);
  }
  console.log(result.message);
}

if (import.meta.main) {
  await queueShippedPull();
}
