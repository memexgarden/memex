import assert from "node:assert/strict";
import test from "node:test";
import { autoMerge } from "./auto-merge.ts";

// Public PR #672 at readiness. Vary only the event and queue conditions.
const repository = { full_name: "memexgarden/memex-v2-preview" };
const pull = {
  number: 672,
  title: "Keep X attachments separate from tweet text across social providers",
  body: null,
  user: { login: "blackforestboi" },
  draft: false,
  head: { sha: "2d67c0e0b2d649f9d3296ba7bf27b92401863285", repo: repository },
  base: { sha: "daec0d549822cf61a60a1b4d9b20141b90aeea22" },
  labels: [{ name: "remote-babysit" }],
};
const event = { repository, pull_request: pull };
const ready = {
  id: "PR_kwDOWbig888AAAABantSkA",
  author: pull.user,
  state: "OPEN",
  title: pull.title,
  body: "",
  isDraft: false,
  isCrossRepository: false,
  baseRefName: "main",
  headRefOid: pull.head.sha,
  isMergeQueueEnabled: true,
  isInMergeQueue: false,
  autoMergeRequest: null,
};
const waiting = { enabledAt: "2026-12-27T18:58:01Z" };

const prior = process.env.TEMPLATE_MAINTAINERS;
test.beforeEach(() => {
  process.env.TEMPLATE_MAINTAINERS = "  , " + pull.user.login.toUpperCase();
});
test.afterEach(() => {
  if (prior === undefined) delete process.env.TEMPLATE_MAINTAINERS;
  else process.env.TEMPLATE_MAINTAINERS = prior;
});

test("drafts, forks and authors outside the exact allowlist make no API calls", () => {
  const unexpected = () => assert.fail("unexpected API call");
  autoMerge({ repository, pull_request: { ...pull, draft: true } }, unexpected);
  autoMerge(
    {
      repository,
      pull_request: { ...pull, head: { ...pull.head, repo: null } },
    },
    unexpected,
  );
  autoMerge(
    {
      repository,
      pull_request: {
        ...pull,
        head: {
          ...pull.head,
          repo: { full_name: pull.user.login + "/memex-v2-preview" },
        },
      },
    },
    unexpected,
  );
  process.env.TEMPLATE_MAINTAINERS = pull.user.login + "-bot";
  autoMerge(event, unexpected);
  delete process.env.TEMPLATE_MAINTAINERS;
  autoMerge(event, unexpected);
});

test("a stale event, disabled queue or existing request never causes a write", () => {
  for (const change of [
    { state: "MERGED" },
    { state: "CLOSED" },
    { title: pull.title.toUpperCase() },
    { body: pull.title },
    { headRefOid: pull.base.sha },
    { baseRefName: "feature/tweet-attachment-urls" },
    { isDraft: true },
    { isCrossRepository: true },
    { author: null },
    { isMergeQueueEnabled: false },
    { isInMergeQueue: true },
    { autoMergeRequest: waiting },
  ]) {
    autoMerge(event, (query) => {
      assert.match(query, /^query/);
      return { repository: { pullRequest: { ...ready, ...change } } };
    });
  }
});

test("the queue request matches the ready commit even if checks are still running", () => {
  for (const queued of [true, false]) {
    const calls: string[] = [];
    const result = autoMerge(event, (query, variables) => {
      if (query.startsWith("query")) {
        calls.push("read");
        assert.deepEqual(variables, {
          owner: "memexgarden",
          name: "memex-v2-preview",
          number: pull.number,
        });
        return { repository: { pullRequest: ready } };
      }
      calls.push("write");
      assert.match(
        query,
        /enablePullRequestAutoMerge\(input: \{pullRequestId: \$id, expectedHeadOid: \$head\}\)/,
      );
      assert.deepEqual(variables, { id: ready.id, head: pull.head.sha });
      return {
        enablePullRequestAutoMerge: {
          pullRequest: {
            isInMergeQueue: queued,
            autoMergeRequest: queued ? null : waiting,
          },
        },
      };
    });
    assert.deepEqual(calls, ["read", "write"]);
    assert.equal(
      result,
      queued ? "Added to the merge queue." : "Auto-merge enabled.",
    );
  }
});

test("a rejected or unconfirmed merge request fails the action", () => {
  for (const rejected of [true, false]) {
    assert.throws(
      () =>
        autoMerge(event, (query) => {
          if (query.startsWith("query"))
            return { repository: { pullRequest: ready } };
          if (rejected) throw new Error("head changed");
          return { enablePullRequestAutoMerge: { pullRequest: ready } };
        }),
      rejected ? /head changed/ : /did not confirm/,
    );
  }
});
