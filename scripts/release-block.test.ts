import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { findMissingFix } from "./deploy/release/prepare-plan.mjs";
import {
  AGENT_STARTED,
  githubApi,
  NO_AGENT,
  readBlockState,
} from "./deploy/release/release-block.mjs";
import {
  check,
  startFixAgent,
  sync,
} from "./deploy/release/release-block-sync.mjs";

const repository = "example/app";
const HOUR = 60 * 60_000;
const START = Date.parse("2026-12-30T10:00:00Z");

type Job = { name: string; conclusion: string; steps?: unknown[] };
type Run = { id: number; conclusion: string };
type Issue = {
  number: number;
  state: string;
  body: string;
  createdAt: string;
  author: { __typename: string; login: string };
  timelineItems: { nodes: { closer: unknown }[] };
};

const steps = [{ name: "Run" }];
const suiteFailed: Job = {
  name: "Release / Black box (ai)",
  conclusion: "failure",
  steps,
};
const failedRun = (id: number): Run => ({ id, conclusion: "failure" });

/** GitHub with release runs (newest first), their jobs and the issues. */
function github({
  runs = [],
  jobs = {},
  issues = [],
  broken,
}: {
  runs?: Run[];
  jobs?: Record<number, Job[]>;
  issues?: Issue[];
  /** A route that GitHub does not answer. */
  broken?: string;
}) {
  /** The fixes that a commit contains. */
  const contains: Record<string, string[]> = { new: ["fix"] };
  const comments: string[] = [];
  const api = async (
    route: string,
    { method = "GET", body }: { method?: string; body?: unknown } = {},
  ) => {
    if (broken && `${method} ${route}`.includes(broken)) {
      throw new Error(`${route} failed (503)`);
    }
    const input = body as Record<string, string>;
    if (route === "graphql") {
      return {
        data: { repository: { issues: { nodes: issues.toReversed() } } },
      };
    }
    if (route.includes("/workflows/release.yml/runs")) {
      assert.match(route, /status=completed/);
      return { workflow_runs: runs };
    }
    const compared = /\/compare\/(\w+)\.\.\.(\w+)$/.exec(route);
    if (compared) {
      const [, fix, sha] = compared;
      return { status: contains[sha!]?.includes(fix!) ? "ahead" : "diverged" };
    }
    const run = /actions\/runs\/(\d+)\/jobs/.exec(route)?.[1];
    if (run) return { jobs: jobs[Number(run)] ?? [suiteFailed] };
    if (route.endsWith("/labels")) {
      throw Object.assign(new Error("exists"), { status: 422 });
    }
    if (route.endsWith("/comments")) {
      comments.push(input.body!);
      return {};
    }
    if (method === "PATCH") {
      const number = Number(route.split("/").at(-1));
      issues.find((issue) => issue.number === number)!.body = input.body!;
      return {};
    }
    assert.equal(`${method} ${route}`, "POST repos/example/app/issues");
    const issue: Issue = {
      number: issues.length + 1,
      state: "OPEN",
      body: input.body!,
      createdAt: new Date(START).toISOString(),
      author: { __typename: "Bot", login: "github-actions" },
      timelineItems: { nodes: [] },
    };
    issues.push(issue);
    return { number: issue.number, created_at: issue.createdAt };
  };
  return { api, issues, comments, runs };
}

function close(issue: Issue, closer: unknown = null) {
  issue.state = "CLOSED";
  issue.timelineItems = { nodes: [{ closer }] };
}

function syncOf(
  server: ReturnType<typeof github>,
  { agentFails = false, now = START } = {},
) {
  const agents: number[] = [];
  const messages: string[] = [];
  const done = sync({
    api: server.api,
    repository,
    owner: "owner",
    startAgent: async (issue: number) => {
      if (agentFails) throw new Error("not reachable");
      agents.push(issue);
    },
    sendMessage: async (text: string) => void messages.push(text),
    now: () => now,
    log: () => {},
  });
  return { done, agents, messages };
}

const checkOf = (server: ReturnType<typeof github>, extra = {}) =>
  check(server.api, {
    repository,
    currentRunId: "99",
    owner: "owner",
    startedBy: "github-actions[bot]",
    ...extra,
  });

test("a failed release blocks the automatic ones until its issue is closed", async () => {
  const server = github({ runs: [failedRun(1)] });
  const first = await checkOf(server);
  assert.equal(first.blocked, true);
  assert.match(first.reason, /issue #1/);
  assert.match(server.issues[0]!.body, /actions\/runs\/1/);
  assert.match(server.issues[0]!.body, /Black box \(ai\)/);

  // The skipped release passed, and the block stays.
  server.runs.unshift({ id: 2, conclusion: "success" });
  assert.equal((await checkOf(server)).blocked, true);
  assert.equal(server.issues.length, 1);

  close(server.issues[0]!);
  assert.equal((await checkOf(server)).blocked, false);
  // Also when the failed release is still the newest one.
  server.runs.shift();
  assert.equal((await checkOf(server)).blocked, false);
});

test("the release after the fix must contain the fix", async () => {
  const server = github({ runs: [failedRun(1)] });
  await checkOf(server);
  close(server.issues[0]!, {
    __typename: "PullRequest",
    baseRepository: { nameWithOwner: repository },
    mergeCommit: { oid: "fix" },
  });
  assert.deepEqual((await checkOf(server)).fixShas, ["fix"]);
  // The scripts of an older commit do not know the rule.
  const old = await checkOf(server, { sha: "old" });
  assert.equal(old.blocked, true);
  assert.match(old.reason, /does not contain fix/);
  assert.equal((await checkOf(server, { sha: "new" })).blocked, false);

  const isAncestor = (fix: string, sha: string) =>
    fix === "fix" && sha === "new";
  const find = (sha: string, fixShas?: string) =>
    findMissingFix({ fixShas, sha, isAncestor });
  assert.equal(find("old", "fix"), "fix");
  assert.equal(find("new", "fix"), undefined);
  assert.equal(find("old", ""), undefined);
  assert.equal(find("old"), undefined);

  // A commit of another repository is never on `main` here.
  close(server.issues[0]!, {
    __typename: "PullRequest",
    baseRepository: { nameWithOwner: "example/operations" },
    mergeCommit: { oid: "elsewhere" },
  });
  assert.deepEqual((await checkOf(server)).fixShas, []);
});

test("a check that cannot read or record a failure fails its release", async () => {
  const runs = [failedRun(1)];
  for (const broken of [
    "graphql",
    "release.yml/runs",
    "/jobs",
    "POST repos/example/app/issues",
  ]) {
    await assert.rejects(checkOf(github({ runs, broken })), /503/, broken);
  }
  // GraphQL answers an error with status 200.
  const api = async () => ({ errors: [{ message: "limit" }], data: null });
  await assert.rejects(readBlockState(api, { repository }), /did not return/);
  const refused = githubApi({
    token: "t",
    fetchImpl: async () => new Response("details", { status: 403 }),
  });
  await assert.rejects(refused("repos/example/app/issues?a=1"), {
    message: "GitHub API GET repos/example/app/issues failed (403)",
  });
});

test("only a release that went wrong counts", async () => {
  const confirm = {
    name: "Confirm the start / Confirm a release that was started by hand",
    conclusion: "failure",
    steps,
  };
  const confirmed = { ...confirm, conclusion: "success" };
  const never = { name: "Release / Plan", conclusion: "cancelled", steps: [] };
  const blocked = async (run: Run, jobs: Job[]) =>
    (
      await readBlockState(
        github({ runs: [run], jobs: { [run.id]: jobs } }).api,
        {
          repository,
        },
      )
    ).blocked;

  assert.equal(await blocked(failedRun(1), [confirm]), false);
  const cancelled = { id: 1, conclusion: "cancelled" };
  assert.equal(await blocked(cancelled, [never]), false);
  // Also while its next job still waited for a computer.
  assert.equal(await blocked(cancelled, [confirmed, never]), true);
  assert.equal(
    await blocked({ id: 1, conclusion: "startup_failure" }, []),
    true,
  );
  assert.equal(
    await blocked(failedRun(1), [{ ...never, conclusion: "timed_out" }]),
    true,
  );
  // A denied release does not hide the failure before it.
  const server = github({
    runs: [failedRun(2), failedRun(1)],
    jobs: { 2: [confirm] },
  });
  assert.equal((await checkOf(server)).blocked, true);
  // Its own run does not count.
  const own = github({
    runs: [{ id: 99, conclusion: "success" }, failedRun(1)],
  });
  assert.equal((await checkOf(own)).blocked, true);
});

test("an issue that a person wrote is no block", async () => {
  const server = github({ runs: [failedRun(1)] });
  await checkOf(server);
  server.runs.length = 0;
  server.issues[0]!.author = { __typename: "User", login: "github-actions" };
  assert.equal((await checkOf(server)).blocked, false);
});

test("one failure starts one agent and tells the owner once", async () => {
  const server = github({ runs: [failedRun(1)] });
  const first = syncOf(server);
  assert.equal(await first.done, "blocked");
  assert.deepEqual(first.agents, [1]);
  assert.equal(first.messages.length, 1);
  const second = syncOf(server);
  assert.equal(await second.done, "blocked");
  assert.deepEqual(second.agents, []);
  assert.deepEqual(second.messages, []);
  assert.equal(server.issues.length, 1);
});

test("an agent that does not start is tried again, and the owner knows", async () => {
  const server = github({ runs: [failedRun(1)] });
  const first = syncOf(server, { agentFails: true });
  assert.equal(await first.done, "blocked");
  assert.match(first.messages[0]!, /no agent could start/);
  const again = syncOf(server, { agentFails: true });
  await again.done;
  assert.deepEqual(again.messages, []);
  // The reminder does not depend on the agent.
  const reminder = syncOf(server, { agentFails: true, now: START + 5 * HOUR });
  await reminder.done;
  assert.equal(reminder.messages.length, 1);
  const later = syncOf(server);
  await later.done;
  assert.deepEqual(later.agents, [1]);
  assert.ok(server.issues[0]!.body.includes(AGENT_STARTED));
});

test("an error after the note never starts a second agent", async () => {
  const server = github({ runs: [failedRun(1)] });
  await checkOf(server);
  const { api } = server;
  let writes = 0;
  server.api = async (route, options) => {
    // The agent did not start, and GitHub refuses to take the note back.
    if (options?.method === "PATCH" && (writes += 1) === 2) {
      throw new Error("GitHub is down");
    }
    return api(route, options);
  };
  await assert.rejects(syncOf(server, { agentFails: true }).done, /is down/);
  const later = syncOf(server, { now: START + 5 * HOUR });
  await later.done;
  assert.deepEqual(later.agents, []);
  assert.equal(later.messages.length, 1);
});

test("the owner hears again about a block that does not end", async () => {
  const server = github({ runs: [failedRun(1)] });
  await syncOf(server).done;
  const at = async (hours: number) => {
    const run = syncOf(server, { now: START + hours * HOUR });
    await run.done;
    return run.messages.length;
  };
  assert.equal(await at(3), 0);
  assert.equal(await at(4), 1);
  assert.equal(await at(15), 0);
  assert.equal(await at(16), 1);
});

test("a release that a person cancelled blocks but starts no agent", async () => {
  const server = github({
    runs: [{ id: 1, conclusion: "cancelled" }],
    jobs: {
      1: [
        { name: "Confirm the start / Confirm", conclusion: "success" },
        { name: "Release / Plan", conclusion: "cancelled", steps },
      ],
    },
  });
  const first = syncOf(server);
  await first.done;
  assert.deepEqual(first.agents, []);
  assert.equal(first.messages.length, 1);
  assert.ok(server.issues[0]!.body.includes(NO_AGENT));
  const second = syncOf(server);
  await second.done;
  assert.deepEqual(second.messages, []);
  // A release that a person starts during the block can fail for real.
  server.runs.unshift(failedRun(2));
  const third = syncOf(server);
  await third.done;
  assert.deepEqual(third.agents, [1]);
});

test("a second failure during a block joins its issue", async () => {
  const server = github({ runs: [failedRun(1)] });
  await syncOf(server).done;
  server.runs.unshift(failedRun(2));
  const second = syncOf(server);
  await second.done;
  assert.deepEqual(second.agents, []);
  assert.equal(server.issues.length, 1);
  close(server.issues[0]!);
  assert.equal((await checkOf(server)).blocked, false);
});

test("nothing happens while releases pass", async () => {
  const server = github({
    runs: [{ id: 2, conclusion: "success" }, failedRun(1)],
  });
  const run = syncOf(server);
  assert.equal(await run.done, "open");
  assert.deepEqual(run.messages, []);
  assert.equal(server.issues.length, 0);
});

test("a release that a person started goes past the block", async () => {
  const server = github({ runs: [failedRun(1)] });
  const manual = { startedBy: "someone", sha: "old" };
  assert.deepEqual(await checkOf(server, manual), {
    blocked: false,
    fixShas: [],
    reason: "",
  });
  // It records the failure, and the automatic releases still wait.
  assert.equal(server.issues.length, 1);
  assert.equal((await checkOf(server)).blocked, true);
  // Also after it passed, because the fix is not merged.
  server.runs.unshift({ id: 2, conclusion: "success" });
  assert.equal((await checkOf(server)).blocked, true);
  // When it fails, its failure joins the block.
  server.runs.unshift(failedRun(3));
  assert.equal((await checkOf(server)).blocked, true);
  assert.match(server.issues[0]!.body, /release-run:3/);
  // An error never opens the way.
  await assert.rejects(checkOf(github({ broken: "graphql" }), manual), /503/);
});

test("the output of the private operations repository stays private", async () => {
  const calls: string[][] = [];
  const request = { repository: "example/operations", issue: 7 };
  let title = "";
  await startFixAgent({
    ...request,
    exec: (_file, args, options) => {
      // With another value the output of `gh` goes to the public log.
      assert.equal(options.stdio, "pipe");
      calls.push(args);
      const id = args.find((arg) => arg.startsWith("request_id="));
      if (id) title = `release fix ${id.slice("request_id=".length)}`;
      return JSON.stringify([{ databaseId: 5, displayTitle: title }]);
    },
  });
  assert.deepEqual(
    calls.map(([, command]) => command),
    ["run", "list", "watch"],
  );
  assert.ok(calls[0]!.includes("issue=7"));
});

const workflow = (name: string) =>
  parse(
    readFileSync(
      new URL(`../.github/workflows/${name}`, import.meta.url),
      "utf8",
    ),
  );

test("each release checks for a block before it does anything", () => {
  const { jobs } = workflow("release.yml");
  assert.equal(jobs.blocked.needs, "confirm");
  assert.equal(jobs.blocked.if, undefined);
  assert.deepEqual(jobs.release.needs, ["confirm", "blocked"]);
  // An empty output, such as after a failed check, starts nothing.
  assert.equal(
    jobs.release.if,
    "${{ needs.blocked.outputs.blocked == 'false' }}",
  );
  assert.equal(
    jobs.release.with.fix_shas,
    "${{ needs.blocked.outputs.fix_shas }}",
  );
});

test("a failed release starts the workflow that blocks the next ones", () => {
  const { jobs } = workflow("release.yml");
  const { needs, if: condition, steps } = jobs["report-failure"];
  // A new job of the release must report its failure too.
  const others = Object.keys(jobs).filter((name) => name !== "report-failure");
  assert.deepEqual(needs, others);
  assert.match(condition, /always\(\)/);
  for (const result of ["failure", "cancelled"]) {
    assert.ok(condition.includes(`contains(needs.*.result, '${result}')`));
  }
  assert.match(steps[0].run, /release-blocked\.yml .*run_id="\$GITHUB_RUN_ID"/);
  const blocked = workflow("release-blocked.yml");
  assert.ok(blocked.on.workflow_dispatch.inputs.run_id);
  // The failed run is not finished while its last job starts the workflow.
  const [wait] = blocked.jobs.sync.steps;
  assert.equal(wait.if, "${{ inputs.run_id }}");
  assert.match(wait.run, /gh run view "\$RUN_ID"/);
});

test("the block follows each release and each timer run", () => {
  const { on } = workflow("release-blocked.yml");
  const names = ["release.yml", "release-timer.yml"].map(
    (name) => workflow(name).name,
  );
  assert.deepEqual(on.workflow_run.workflows, names);
  assert.deepEqual(on.workflow_run.types, ["completed"]);
  // Both jobs write the issue, so only one of them runs at a time.
  const group = { group: "release-block", queue: "max" };
  assert.deepEqual(
    workflow("release-blocked.yml").jobs.sync.concurrency,
    group,
  );
  assert.deepEqual(workflow("release.yml").jobs.blocked.concurrency, group);
});
