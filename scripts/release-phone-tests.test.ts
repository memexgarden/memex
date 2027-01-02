import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import {
  DAILY_WORKFLOW_PATH,
  evaluatePhoneTestCheck,
  inspectDailyPhoneTests,
  inspectPhoneTestsRun,
  IOS_SKIPPED_STEP_NAME,
  PREPARE_JOB_NAME,
  TESTED_SHA_STEP_PREFIX,
} from "./deploy/release/phone-test-status.mjs";
import { listMainCommits } from "./deploy/release/select-commit.mjs";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function prepareJob(sha: string, extraSteps: Record<string, unknown>[] = []) {
  return {
    name: PREPARE_JOB_NAME,
    status: "completed",
    conclusion: "success",
    steps: [
      { name: `${TESTED_SHA_STEP_PREFIX}${sha}`, conclusion: "success" },
      ...extraSteps,
    ],
  };
}

function mockPhoneRunFetch({
  run,
  jobs,
  dailyRuns = [],
  dailyJobsByRunId = {},
}: {
  run: Record<string, unknown>;
  jobs: Record<string, unknown>[];
  dailyRuns?: Record<string, unknown>[];
  dailyJobsByRunId?: Record<number, Record<string, unknown>[]>;
}) {
  return async (input: URL | RequestInfo) => {
    const url = input instanceof Request ? input.url : String(input);
    const parsed = new URL(url);
    if (parsed.pathname.endsWith(`/actions/runs/${run.id}`)) {
      return new Response(JSON.stringify(run), { status: 200 });
    }
    if (parsed.pathname.endsWith(`/actions/runs/${run.id}/jobs`)) {
      return new Response(JSON.stringify({ jobs }), { status: 200 });
    }
    if (parsed.pathname.endsWith("/workflows/release-daily.yml/runs")) {
      return new Response(JSON.stringify({ workflow_runs: dailyRuns }), {
        status: 200,
      });
    }
    const jobsMatch = /\/actions\/runs\/(\d+)\/jobs$/.exec(parsed.pathname);
    if (jobsMatch) {
      return new Response(
        JSON.stringify({
          jobs: dailyJobsByRunId[Number(jobsMatch[1])] ?? [],
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("inspectPhoneTestsRun refuses wrong workflow, wrong branch, missing sha, or mismatched sha", async () => {
  const validRun = {
    id: 700,
    path: DAILY_WORKFLOW_PATH,
    head_branch: "main",
    html_url: "https://example.test/runs/700",
  };
  const validJobs = [
    prepareJob(SHA_A),
    { name: "Android phone tests", status: "completed", conclusion: "success" },
    { name: "iOS / iPhone tests", status: "completed", conclusion: "success" },
  ];

  await assert.rejects(
    () =>
      inspectPhoneTestsRun({
        runId: "700",
        expectedSha: SHA_A,
        repository: "org/repo",
        token: "tok",
        fetchImpl: mockPhoneRunFetch({
          run: { ...validRun, path: ".github/workflows/release.yml" },
          jobs: validJobs,
        }),
      }),
    /expected "\.github\/workflows\/release-daily\.yml"/,
  );

  await assert.rejects(
    () =>
      inspectPhoneTestsRun({
        runId: "700",
        expectedSha: SHA_A,
        repository: "org/repo",
        token: "tok",
        fetchImpl: mockPhoneRunFetch({
          run: { ...validRun, head_branch: "feature/test" },
          jobs: validJobs,
        }),
      }),
    /expected branch "main"/,
  );

  await assert.rejects(
    () =>
      inspectPhoneTestsRun({
        runId: "700",
        expectedSha: SHA_A,
        repository: "org/repo",
        token: "tok",
        fetchImpl: mockPhoneRunFetch({
          run: validRun,
          jobs: [
            {
              name: PREPARE_JOB_NAME,
              status: "completed",
              conclusion: "success",
              steps: [],
            },
          ],
        }),
      }),
    /missing tested commit/,
  );

  await assert.rejects(
    () =>
      inspectPhoneTestsRun({
        runId: "700",
        expectedSha: SHA_B,
        repository: "org/repo",
        token: "tok",
        fetchImpl: mockPhoneRunFetch({
          run: validRun,
          jobs: validJobs,
        }),
      }),
    /tested .* expected/,
  );
});

test("evaluatePhoneTestCheck handles pass, fail, cancel, unchanged-iOS skip, and manual dispatch", async () => {
  const baseRun = {
    id: 701,
    path: DAILY_WORKFLOW_PATH,
    head_branch: "main",
    html_url: "https://example.test/runs/701",
  };

  // Android passed, iOS failed -> Android allowed + skips duplicate tests; iOS blocks store + OTA.
  const mixed = await evaluatePhoneTestCheck({
    phoneTestsRunId: "701",
    sha: SHA_A,
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockPhoneRunFetch({
      run: baseRun,
      jobs: [
        prepareJob(SHA_A),
        {
          name: "Android phone tests",
          status: "completed",
          conclusion: "success",
        },
        {
          name: "iOS / iPhone tests",
          status: "completed",
          conclusion: "failure",
        },
      ],
    }),
  });
  assert.deepEqual(mixed.skipTests, { android: true, ios: false });
  assert.ok("mobile-native-ios" in mixed.paused);
  assert.ok("mobile-ota-ios" in mixed.paused);
  assert.equal("mobile-native-android" in mixed.paused, false);
  assert.equal("mobile-ota-android" in mixed.paused, false);

  // Android cancelled, iOS skipped because inputs unchanged (last iOS passed).
  const cancelledAndSkipped = await evaluatePhoneTestCheck({
    phoneTestsRunId: "701",
    sha: SHA_A,
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockPhoneRunFetch({
      run: baseRun,
      jobs: [
        prepareJob(SHA_A, [
          { name: IOS_SKIPPED_STEP_NAME, conclusion: "success" },
        ]),
        {
          name: "Android phone tests",
          status: "completed",
          conclusion: "cancelled",
        },
      ],
      dailyRuns: [
        {
          id: 650,
          head_branch: "main",
          status: "completed",
          html_url: "https://example.test/runs/650",
        },
      ],
      dailyJobsByRunId: {
        650: [
          {
            name: "iOS / iPhone tests",
            status: "completed",
            conclusion: "success",
          },
        ],
      },
    }),
  });
  assert.deepEqual(cancelledAndSkipped.skipTests, {
    android: false,
    ios: false,
  });
  assert.ok("mobile-native-android" in cancelledAndSkipped.paused);
  assert.ok("mobile-ota-android" in cancelledAndSkipped.paused);
  assert.equal("mobile-native-ios" in cancelledAndSkipped.paused, false);
  assert.equal("mobile-ota-ios" in cancelledAndSkipped.paused, false);

  // Manual daily dispatch without phone_tests_run: never skips native tests and never blocks native targets.
  const manual = await evaluatePhoneTestCheck({
    phoneTestsRunId: "",
    sha: SHA_A,
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockPhoneRunFetch({
      run: baseRun,
      jobs: [],
      dailyRuns: [
        {
          id: 650,
          head_branch: "main",
          status: "completed",
          html_url: "https://example.test/runs/650",
        },
      ],
      dailyJobsByRunId: {
        650: [
          {
            name: "Android phone tests",
            status: "completed",
            conclusion: "failure",
          },
          {
            name: "iOS / iPhone tests",
            status: "completed",
            conclusion: "success",
          },
        ],
      },
    }),
  });
  assert.deepEqual(manual.skipTests, { android: false, ios: false });
  assert.ok("mobile-ota-android" in manual.paused);
  assert.equal("mobile-native-android" in manual.paused, false);
});

test("a passed run does not release a platform whose newer tests failed or cannot be read", async () => {
  const passed = [
    prepareJob(SHA_A),
    { name: "Android phone tests", status: "completed", conclusion: "success" },
    { name: "iOS / iPhone tests", status: "completed", conclusion: "success" },
  ];
  const run = {
    id: 701,
    path: DAILY_WORKFLOW_PATH,
    head_branch: "main",
    html_url: "https://example.test/runs/701",
  };
  const check = (fetchImpl: ReturnType<typeof mockPhoneRunFetch>) =>
    evaluatePhoneTestCheck({
      phoneTestsRunId: "701",
      sha: SHA_A,
      repository: "org/repo",
      token: "tok",
      fetchImpl,
    });
  const withDailyRun = (id: number) =>
    mockPhoneRunFetch({
      run,
      jobs: passed,
      dailyRuns: [{ id, head_branch: "main" }],
      dailyJobsByRunId: {
        [id]: [
          {
            name: "Android phone tests",
            status: "completed",
            conclusion: "failure",
          },
          {
            name: "iOS / iPhone tests",
            status: "completed",
            conclusion: "success",
          },
        ],
      },
    });

  const newer = await check(withDailyRun(702));
  assert.deepEqual(Object.keys(newer.paused).sort(), [
    "mobile-native-android",
    "mobile-ota-android",
  ]);
  assert.deepEqual(newer.skipTests, { android: false, ios: true });

  const older = await check(withDailyRun(650));
  assert.deepEqual(older.paused, {});
  assert.deepEqual(older.skipTests, { android: true, ios: true });

  const readable = mockPhoneRunFetch({ run, jobs: passed });
  const unreadable = await check(async (input) =>
    String(input).includes("/workflows/")
      ? new Response("private response text", { status: 503 })
      : readable(input),
  );
  assert.deepEqual(Object.keys(unreadable.paused).sort(), [
    "mobile-ota-android",
    "mobile-ota-ios",
  ]);
  assert.deepEqual(unreadable.skipTests, { android: false, ios: false });
  assert.match(unreadable.dailyStatus.error ?? "", /failed \(503\)$/);
  assert.doesNotMatch(JSON.stringify(unreadable), /private response text/);
});

test("the OTA job checks the phone tests again before it publishes and records", () => {
  const workflow = parse(
    readFileSync(
      new URL("../.github/workflows/release-mobile-ota.yml", import.meta.url),
      "utf8",
    ),
  );
  const { steps, permissions } = workflow.jobs.publish;
  const index = steps.findIndex(
    (step: { id?: string }) => step.id === "publish",
  );
  const [check, publish, record] = steps.slice(index - 1, index + 2);
  assert.match(check.run, /phone-test-status\.mjs check/);
  assert.equal(permissions.actions, "read");

  // These GitHub expressions are also valid JavaScript.
  const holds = (step: { if: string }, context: Record<string, unknown>) =>
    Boolean(
      runInNewContext(step.if.replace(/^\$\{\{|\}\}$/g, ""), {
        format: (text: string, value: string) => text.replace("{0}", value),
        ...context,
      }),
    );
  for (const [rehearsal, platform, paused, ships] of [
    [false, "ios", "false", true],
    [false, "android", "false", true],
    [false, "ios", "true", false],
    [true, "ios", undefined, false],
  ] as const) {
    const context = {
      inputs: { rehearsal },
      matrix: { platform },
      steps: {
        [check.id]: {
          outputs: {
            android_ota_paused: "true",
            ios_ota_paused: "true",
            [`${platform}_ota_paused`]: paused,
          },
        },
      },
    };
    assert.equal(holds(check, context), !rehearsal);
    assert.equal(holds(publish, context), ships);
  }
  for (const outcome of ["success", "failure", "skipped"]) {
    const context = { steps: { [publish.id]: { outcome } } };
    assert.equal(holds(record, context), outcome === "success");
  }
});

test("inspectDailyPhoneTests reads in-progress runs without letting unfinished jobs hide prior results", async () => {
  const seenUrls: string[] = [];
  const status = await inspectDailyPhoneTests({
    repository: "org/repo",
    token: "tok",
    fetchImpl: async (input: URL | RequestInfo) => {
      const url = input instanceof Request ? input.url : String(input);
      seenUrls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/workflows/release-daily.yml/runs")) {
        assert.equal(parsed.searchParams.get("status"), null);
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 300,
                head_branch: "main",
                status: "in_progress",
                head_sha: SHA_B,
                html_url: "https://example.test/runs/300",
              },
              {
                id: 200,
                head_branch: "main",
                status: "completed",
                head_sha: SHA_A,
                html_url: "https://example.test/runs/200",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (parsed.pathname.endsWith("/runs/300/jobs")) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                name: "Android phone tests",
                status: "in_progress",
                conclusion: null,
              },
              {
                name: "iOS / iPhone tests",
                status: "completed",
                conclusion: "failure",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (parsed.pathname.endsWith("/runs/200/jobs")) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                name: "Android phone tests",
                status: "completed",
                conclusion: "success",
              },
              {
                name: "iOS / iPhone tests",
                status: "completed",
                conclusion: "success",
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  assert.equal(status.error, null);
  assert.equal(status.ios.status, "failure");
  assert.equal(status.ios.runId, 300);
  assert.equal(status.android.status, "success");
  assert.equal(status.android.runId, 200);
  assert.ok(seenUrls.some((url) => !url.includes("status=completed")));
});

test("listMainCommits fails clearly when origin/main is missing instead of falling back to HEAD", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "select-commit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.test",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.test",
      },
    }).trim();

  git("init", "-b", "main");
  writeFileSync(path.join(dir, "file.txt"), "one\n");
  git("add", "file.txt");
  git("commit", "-m", "initial");
  const head = git("rev-parse", "HEAD");

  assert.throws(
    () => listMainCommits({ repoRoot: dir }),
    /Missing git ref "origin\/main"/,
  );

  git("update-ref", "refs/remotes/origin/main", head);
  assert.deepEqual(listMainCommits({ repoRoot: dir }), [head]);
});

test("the daily run keeps one issue open while the phone tests fail", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "phone-issue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = path.join(dir, "calls");
  writeFileSync(
    path.join(dir, "gh"),
    `#!/bin/sh
if [ "$2" = list ]; then printf "%s" "$OPEN_ISSUE"; else echo "$2 $3" >> ${calls}; fi
`,
    { mode: 0o755 },
  );
  const workflow = parse(
    readFileSync(
      new URL("../.github/workflows/release-daily.yml", import.meta.url),
      "utf8",
    ),
  );
  for (const [passed, openIssue, expected] of [
    ["false", "", "create --title\n"],
    ["false", "12", "comment 12\n"],
    ["true", "12", "close 12\n"],
    ["true", "", ""],
  ] as const) {
    writeFileSync(calls, "");
    execFileSync("bash", ["-c", workflow.jobs.report.steps[0].run], {
      env: {
        PATH: `${dir}${path.delimiter}${process.env.PATH}`,
        TITLE: "Phone tests",
        RESULT: "result",
        PASSED: passed,
        OPEN_ISSUE: openIssue,
      },
    });
    assert.equal(readFileSync(calls, "utf8"), expected);
  }
});
