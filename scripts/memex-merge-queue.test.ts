import assert from "node:assert/strict";
import test from "node:test";
import { enterMergeQueue, type QueueState } from "./memex-merge-queue.ts";

// Public PR #705, which waited 35 minutes with the request of a workflow.
const head = "17ef62621bd869c1de612cf253e57ff4284ce3c8";
const byWorkflow = { enabledBy: { __typename: "Bot" } };
const byPerson = { enabledBy: { __typename: "User" } };
type Pull = QueueState["repository"]["pullRequest"];
const blocked: Pull = {
  id: "PR_705",
  state: "OPEN",
  isDraft: false,
  headRefOid: head,
  mergeStateStatus: "BLOCKED",
  isMergeQueueEnabled: true,
  isInMergeQueue: false,
  autoMergeRequest: null,
};

// Each poll gives the next state, and the last one repeats.
function github(
  polls: (Partial<Pull> | Error)[],
  {
    signed = true,
    permission = "ADMIN",
    refuse = [],
    orders = [],
  }: {
    signed?: boolean;
    permission?: string;
    refuse?: string[];
    // The migration problem of each check. The last one repeats.
    orders?: (string | Error | undefined)[];
  } = {},
) {
  const writes: string[] = [];
  let poll = 0;
  let order = 0;
  const api = {
    read: (): QueueState => {
      const next = polls[Math.min(poll, polls.length - 1)]!;
      poll += 1;
      if (next instanceof Error) {
        throw next;
      }
      return {
        repository: {
          viewerPermission: permission,
          pullRequest: { ...blocked, ...next },
        },
      };
    },
    signedOff: () => signed,
    migrationProblem: () => {
      const next = orders[Math.min(order, orders.length - 1)];
      order += 1;
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    write: (action: string, variables: { head?: string }) => {
      assert.equal(variables.head, action === "withdraw" ? undefined : head);
      writes.push(action);
      if (refuse.includes(action)) {
        throw new Error(`GitHub refused ${action}`);
      }
    },
    wait: () => Promise.resolve(),
  };
  return { writes, ship: () => enterMergeQueue({ head, api, attempts: 4 }) };
}

test("the request of a workflow is replaced, and the PR is queued when its checks pass", async () => {
  const { writes, ship } = github([
    { autoMergeRequest: byWorkflow },
    { autoMergeRequest: byPerson },
    { autoMergeRequest: byPerson, mergeStateStatus: "CLEAN" },
    { isInMergeQueue: true },
  ]);
  assert.match((await ship()).message, /is in the merge queue/);
  assert.deepEqual(writes, ["withdraw", "request", "enqueue"]);
});

test("a stuck PR whose checks passed goes into the queue at once", async () => {
  const { writes, ship } = github([
    { autoMergeRequest: byWorkflow, mergeStateStatus: "CLEAN" },
    { state: "MERGED" },
  ]);
  assert.match((await ship()).message, /is merged/);
  assert.deepEqual(writes, ["enqueue"]);
});

test("a PR that never reaches the queue fails with the last cause", async () => {
  await assert.rejects(
    github([{ mergeStateStatus: "CLEAN" }], { refuse: ["enqueue"] }).ship(),
    /GitHub refused enqueue/,
  );
  await assert.rejects(github([new Error("offline")]).ship(), /offline/);
  const other = github([{ headRefOid: "0".repeat(40) }]);
  await assert.rejects(other.ship(), /not the pushed commit/);
  assert.deepEqual(other.writes, []);
});

test("checks that still run leave a personal request and are no success", async () => {
  const { writes, ship } = github([{}, { autoMergeRequest: byPerson }]);
  assert.equal((await ship()).status, "waiting");
  assert.deepEqual(writes, ["request"]);
});

test("a request stays waiting when the last read fails or the checks just passed", async () => {
  const requested = { autoMergeRequest: byPerson };
  for (const last of [
    new Error("offline"),
    { ...requested, mergeStateStatus: "CLEAN" },
  ]) {
    const { ship } = github([new Error("offline"), requested, requested, last]);
    assert.equal((await ship()).status, "waiting");
  }
  const refused = github([{ ...requested, mergeStateStatus: "CLEAN" }], {
    refuse: ["enqueue"],
  });
  await assert.rejects(refused.ship(), /GitHub refused enqueue/);
});

test("the last read confirms and never writes", async () => {
  const { writes, ship } = github([
    new Error("offline"),
    new Error("offline"),
    { mergeStateStatus: "CLEAN" },
    { isInMergeQueue: true },
  ]);
  assert.equal((await ship()).status, "done");
  assert.deepEqual(writes, ["enqueue"]);
  const late = github([
    new Error("offline"),
    new Error("offline"),
    new Error("offline"),
    { mergeStateStatus: "CLEAN" },
  ]);
  await assert.rejects(late.ship());
  assert.deepEqual(late.writes, []);
});

test("a failed read and a late commit are read again", async () => {
  const { ship } = github([
    new Error("offline"),
    { headRefOid: "0".repeat(40) },
    { isInMergeQueue: true },
  ]);
  assert.match((await ship()).message, /is in the merge queue/);
});

test("a pending merge request reports a conflict on the first read", async () => {
  const { ship, writes } = github([
    { autoMergeRequest: byPerson, mergeStateStatus: "DIRTY" },
    { isInMergeQueue: true },
  ]);
  await assert.rejects(ship(), /conflict/);
  assert.deepEqual(writes, []);
});

test("a PR that cannot merge fails without a request", async () => {
  const cases: [Partial<Pull>, boolean, RegExp][] = [
    [{ isDraft: true }, true, /draft/],
    [{ state: "CLOSED" }, true, /closed/],
    [{ mergeStateStatus: "DIRTY" }, true, /conflict/],
    [{}, false, /No maintainer sign-off/],
    [{ mergeStateStatus: "CLEAN" }, false, /No maintainer sign-off/],
  ];
  for (const [change, signed, message] of cases) {
    const { writes, ship } = github([change], { signed });
    await assert.rejects(ship(), message);
    assert.deepEqual(writes, []);
  }
});

test("a fork without a queue and a login that cannot merge make no request", async () => {
  const noQueue = github([{ isMergeQueueEnabled: false }]);
  assert.match((await noQueue.ship()).message, /no merge queue/);
  const reader = github([{}], { permission: "READ" });
  assert.match((await reader.ship()).message, /A maintainer adds/);
  assert.deepEqual([...noQueue.writes, ...reader.writes], []);
});

// The message of `orderProblem` for public PR #704.
const late =
  "20261228150000_grant_direct_pg_search_backlinks_and_chunks.sql sorts before 20261228151000_keep_v1_links_on_the_import.sql of main.";

test("a late migration stops a new request, and leaves one that stands", async () => {
  const clean = github([{ mergeStateStatus: "CLEAN" }], { orders: [late] });
  await assert.rejects(clean.ship(), new RegExp(late));
  assert.deepEqual(clean.writes, []);

  for (const autoMergeRequest of [byWorkflow, byPerson]) {
    const requested = github([{ autoMergeRequest }], { orders: [late] });
    const result = await requested.ship();
    assert.equal(result.status, "unverified");
    assert.match(result.message, /sorts before[^]*still has a merge request/);
    assert.deepEqual(requested.writes, []);
  }
});

test("a PR stays in the queue and is no success when a later migration got in before it", async () => {
  const { writes, ship } = github(
    [{ mergeStateStatus: "CLEAN" }, { isInMergeQueue: true }],
    { orders: [undefined, late] },
  );
  const result = await ship();
  assert.equal(result.status, "unverified");
  assert.match(result.message, /sorts before[^]*is in the merge queue/);
  assert.deepEqual(writes, ["enqueue"]);
});

test("a queue entry with an unread migration order is no success", async () => {
  const unread = github([{ isInMergeQueue: true }], {
    orders: [new Error("offline")],
  });
  const result = await unread.ship();
  assert.equal(result.status, "unverified");
  assert.match(result.message, /could not be checked: offline/);
  assert.deepEqual(unread.writes, []);
});

test("an unread migration order is read again and never writes", async () => {
  const again = github(
    [
      { mergeStateStatus: "CLEAN" },
      { mergeStateStatus: "CLEAN" },
      { isInMergeQueue: true },
    ],
    { orders: [new Error("offline"), undefined] },
  );
  assert.equal((await again.ship()).status, "done");
  assert.deepEqual(again.writes, ["enqueue"]);

  const never = github([{ mergeStateStatus: "CLEAN" }], {
    orders: [new Error("offline")],
  });
  await assert.rejects(never.ship(), /order could not be checked: offline/);
  assert.deepEqual(never.writes, []);
});

test("an existing merge request with an unread order is unverified", async () => {
  const request = github([{ autoMergeRequest: byPerson }], {
    orders: [new Error("offline")],
  });
  const result = await request.ship();
  assert.equal(result.status, "unverified");
  assert.match(result.message, /merge request.*offline/);
  assert.deepEqual(request.writes, []);
});
