import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  computeIosInputsHash,
  inspectDailyPhoneTests,
  matchesJobName,
  resolvePhoneTestPauses,
  shouldRunDailyIosTests,
} from "./deploy/release/phone-test-status.mjs";
import { findChangedHourlyTargets } from "./deploy/release/prepare-plan.mjs";
import { selectReleaseCommit } from "./deploy/release/select-commit.mjs";
import { HOURLY_TARGET_IDS } from "./deploy/release/targets.mjs";

function readWorkflow(filename: string) {
  return readFileSync(
    new URL(`../.github/workflows/${filename}`, import.meta.url),
    "utf8",
  );
}

test("release.yml starts only by dispatch and keeps release-main lock", () => {
  const doc = parse(readWorkflow("release.yml"));
  assert.deepEqual(Object.keys(doc.on), ["workflow_dispatch"]);
  assert.equal(doc.on.workflow_dispatch.inputs.cadence.default, "all");
  assert.ok(doc.on.workflow_dispatch.inputs.sha);
  assert.ok(doc.on.workflow_dispatch.inputs.prepared_hash);
  assert.equal(doc.on.workflow_dispatch.inputs.phone_tests_run.type, "string");
  assert.deepEqual(doc.concurrency, {
    group: "release-main",
    queue: "max",
  });
  assert.equal(doc.jobs.release.with.cadence, "${{ inputs.cadence }}");
  assert.equal(
    doc.jobs.release.with.require_ci_passed,
    "${{ inputs.cadence == 'hourly' }}",
  );
  assert.equal(
    doc.jobs.release.with.phone_tests_run,
    "${{ inputs.phone_tests_run }}",
  );
  assert.match(doc.jobs["prepare-native"].if, /!inputs\.sha/);
  assert.match(doc.jobs["finalize-native"].if, /!cancelled\(\)/);
  assert.match(doc.jobs["record-native"].if, /!cancelled\(\)/);
});

test("internal release workflow dispatches of release.yml pass expected cadences", () => {
  const workflowDir = new URL("../.github/workflows/", import.meta.url);
  const files = readdirSync(workflowDir).filter(
    (name) => name.startsWith("release") && name.endsWith(".yml"),
  );
  const dispatches: { file: string; line: string }[] = [];
  for (const file of files) {
    for (const line of readWorkflow(file).split("\n")) {
      if (line.includes("gh workflow run release.yml")) {
        dispatches.push({ file, line: line.trim() });
      }
    }
  }
  assert.ok(dispatches.length >= 3);
  for (const entry of dispatches) {
    if (entry.file === "release-daily.yml") {
      assert.match(entry.line, /-f\s+cadence=daily\b/);
      assert.match(entry.line, /-f\s+"?sha=\$\{RELEASE_SHA\}"?/);
      assert.match(
        entry.line,
        /-f\s+"?phone_tests_run=\$\{PHONE_TESTS_RUN\}"?/,
      );
    } else {
      assert.match(
        entry.line,
        /-f\s+cadence=hourly\b/,
        `${entry.file} must pass -f cadence=hourly: ${entry.line}`,
      );
    }
  }
});

test("release-daily.yml runs phone tests outside release-main and dispatches release.yml", () => {
  const raw = readWorkflow("release-daily.yml");
  const doc = parse(raw);
  assert.deepEqual(Object.keys(doc.on), ["workflow_dispatch"]);
  assert.notEqual(doc.concurrency?.group, "release-main");

  // Phone tests must not hold release-main.
  assert.equal(doc.jobs.android.name, "Android phone tests");
  assert.equal(doc.jobs.android.concurrency, undefined);
  assert.equal(doc.jobs.android.env.E2E_NS, "mobile-ci");
  assert.equal(doc.jobs.android.env.E2E_PORT_OFFSET, "7000");
  const androidStep = doc.jobs.android.steps.find(
    (step: { uses?: string }) => step.uses === "./.github/actions/android-e2e",
  );
  assert.ok(androidStep);
  assert.equal(
    androidStep.with["stripe-secret-key"],
    "${{ secrets.E2E_STRIPE_SECRET_KEY }}",
  );

  assert.equal(doc.jobs.ios.concurrency, undefined);
  assert.equal(doc.jobs.ios.uses, "./.github/workflows/release-ios-tests.yml");
  assert.match(doc.jobs.ios.if, /run_ios_tests == 'true'/);

  // release-daily.yml dispatches release.yml instead of calling release-pipeline.yml directly.
  assert.equal(doc.jobs.release, undefined);
  assert.equal(doc.jobs["finalize-native"], undefined);
  assert.equal(doc.jobs["record-native"], undefined);
  assert.doesNotMatch(raw, /release-pipeline\.yml/);

  const dispatch = doc.jobs.dispatch;
  assert.equal(dispatch.name, "Start the daily release");
  assert.deepEqual(dispatch.needs, [
    "prepare",
    "android",
    "ios",
    "confirm-dispatch",
  ]);
  assert.deepEqual(dispatch.permissions, { actions: "write" });
  assert.match(dispatch.if, /!cancelled\(\)/);
  assert.match(dispatch.if, /needs\.confirm-dispatch\.result == 'success'/);
  const confirmation = doc.jobs["confirm-dispatch"];
  assert.deepEqual(confirmation.needs, ["prepare", "android", "ios"]);
  assert.match(confirmation.if, /!cancelled\(\)/);
  assert.match(
    confirmation.if,
    /needs\.prepare\.outputs\.has_commit == 'true'/,
  );

  const prepareSteps = doc.jobs.prepare.steps as { name?: string }[];
  assert.ok(
    prepareSteps.some((step) =>
      step.name?.startsWith("Tested commit: ${{ steps.select.outputs.sha }}"),
    ),
  );

  const iosTests = parse(readWorkflow("release-ios-tests.yml"));
  assert.equal(iosTests.jobs.result.name, "iPhone tests");
});

test("release-pipeline.yml and release-daily.yml verify main ancestry and prepare-plan before running code", () => {
  for (const [file, jobKey] of [
    ["release-pipeline.yml", "plan"],
    ["release-daily.yml", "prepare"],
  ] as const) {
    const doc = parse(readWorkflow(file));
    const steps = doc.jobs[jobKey].steps as {
      name?: string;
      uses?: string;
      run?: string;
    }[];
    const checkoutIdx = steps.findIndex((s) =>
      s.uses?.startsWith("actions/checkout@"),
    );
    const nodeIdx = steps.findIndex((s) =>
      s.uses?.startsWith("actions/setup-node@"),
    );
    assert.equal(checkoutIdx, 0, `${file}: checkout must be first`);
    assert.ok(nodeIdx >= 2, `${file}: guard step must precede setup-node`);
    const guard = steps[checkoutIdx + 1];
    assert.equal(
      guard.uses,
      undefined,
      `${file}: guard must be a plain shell step`,
    );
    assert.match(
      guard.run ?? "",
      /git merge-base --is-ancestor HEAD origin\/main/,
    );
    assert.match(
      guard.run ?? "",
      /test -f scripts\/deploy\/release\/prepare-plan\.mjs/,
    );
    assert.match(guard.run ?? "", /Choose a newer commit/i);
  }

  const pipeline = parse(readWorkflow("release-pipeline.yml"));
  const inputs = pipeline.on.workflow_call.inputs;
  assert.equal(inputs.android_phone_tests_result, undefined);
  assert.equal(inputs.ios_phone_tests_result, undefined);
  assert.equal(inputs.phone_tests_run.type, "string");
  assert.equal(
    pipeline.jobs["mobile-native"].with.skip_ios_tests,
    "${{ !inputs.rehearsal && needs.plan.outputs.skip_ios_tests == 'true' }}",
  );
  assert.equal(
    pipeline.jobs["mobile-native"].with.skip_android_tests,
    "${{ !inputs.rehearsal && needs.plan.outputs.skip_android_tests == 'true' }}",
  );
});

test("release-mobile-ota.yml no longer runs the Android suite and precheck precedes setup-ci-deps", () => {
  const ota = readWorkflow("release-mobile-ota.yml");
  assert.doesNotMatch(ota, /android-e2e/);
  const otaDoc = parse(ota);
  assert.equal(otaDoc.jobs.android, undefined);
  assert.equal(otaDoc.jobs.publish.needs, "select");

  const pipeline = parse(readWorkflow("release-pipeline.yml"));
  const planSteps = pipeline.jobs.plan.steps as {
    id?: string;
    uses?: string;
    if?: string;
  }[];
  const precheckIdx = planSteps.findIndex((step) => step.id === "precheck");
  const depsIdx = planSteps.findIndex(
    (step) => step.uses === "./.github/actions/setup-ci-deps",
  );
  assert.ok(precheckIdx >= 0 && depsIdx > precheckIdx);
  const daily = parse(readWorkflow("release-daily.yml"));
  for (const [steps, selected] of [
    [planSteps, "precheck"],
    [daily.jobs.prepare.steps, "select"],
  ] as const) {
    const beforeDeps = steps[
      steps.findIndex(
        (step: { uses?: string }) =>
          step.uses === "./.github/actions/setup-ci-deps",
      ) - 1
    ] as { run?: string; env?: Record<string, string> };
    assert.equal(beforeDeps.run, 'git checkout --detach "$RELEASE_SHA"');
    assert.deepEqual(beforeDeps.env, {
      RELEASE_SHA: `\${{ steps.${selected}.outputs.sha }}`,
    });
  }
  assert.match(daily.jobs.report.if, /needs\.prepare\.result == 'success'/);
  assert.match(
    planSteps[depsIdx].if ?? "",
    /steps\.precheck\.outputs\.should_run == 'true'/,
  );
});

test("selectReleaseCommit picks newest CI-passed main push commit and never steps behind live floor", async () => {
  const commits = ["c5", "c4", "c3", "c2", "c1"];

  function mockFetch({
    runs,
    jobsByRunId,
  }: {
    runs: Record<string, unknown>[];
    jobsByRunId: Record<number, Record<string, unknown>[]>;
  }) {
    return async (input: URL | RequestInfo) => {
      const url = input instanceof Request ? input.url : String(input);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/workflows/ci.yml/runs")) {
        return new Response(JSON.stringify({ workflow_runs: runs }), {
          status: 200,
        });
      }
      const match = /\/actions\/runs\/(\d+)\/jobs$/.exec(parsed.pathname);
      if (match) {
        return new Response(
          JSON.stringify({ jobs: jobsByRunId[Number(match[1])] ?? [] }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
  }

  // c5 has only a merge-queue run (must be ignored) and an in-progress main push;
  // c4 failed on main; c3 passed on main; live floor is c2.
  const picked = await selectReleaseCommit({
    commits,
    ledger: { web: { hash: "h", sha: "c2" } },
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockFetch({
      runs: [
        {
          id: 50,
          head_sha: "c5",
          head_branch: "gh-readonly-queue/main/pr-1",
          event: "push",
          status: "completed",
          conclusion: "success",
          html_url: "https://example.test/runs/50",
        },
        {
          id: 51,
          head_sha: "c5",
          head_branch: "main",
          event: "push",
          status: "in_progress",
          conclusion: null,
          html_url: "https://example.test/runs/51",
        },
        {
          id: 40,
          head_sha: "c4",
          head_branch: "main",
          event: "push",
          status: "completed",
          conclusion: "failure",
          html_url: "https://example.test/runs/40",
        },
        {
          id: 30,
          head_sha: "c3",
          head_branch: "main",
          event: "push",
          status: "completed",
          conclusion: "success",
          html_url: "https://example.test/runs/30",
        },
      ],
      jobsByRunId: {
        30: [{ name: "CI passed", status: "completed", conclusion: "success" }],
      },
    }),
  });
  assert.equal(picked.sha, "c3");
  assert.equal(picked.skippedCount, 2);

  // Never step behind live commit c4 even though c3 passed CI.
  const blockedByFloor = await selectReleaseCommit({
    commits,
    ledger: {
      web: { hash: "h1", sha: "c4" },
      extension: { hash: "h2", sha: "c1" },
    },
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockFetch({
      runs: [
        {
          id: 51,
          head_sha: "c5",
          head_branch: "main",
          event: "push",
          status: "in_progress",
          conclusion: null,
        },
        {
          id: 40,
          head_sha: "c4",
          head_branch: "main",
          event: "push",
          status: "completed",
          conclusion: "failure",
        },
        {
          id: 30,
          head_sha: "c3",
          head_branch: "main",
          event: "push",
          status: "completed",
          conclusion: "success",
        },
      ],
      jobsByRunId: {
        30: [{ name: "CI passed", status: "completed", conclusion: "success" }],
      },
    }),
  });
  assert.equal(blockedByFloor.sha, null);
  assert.equal(blockedByFloor.liveFloorSha, "c4");
  assert.match(blockedByFloor.reason, /at or after live commit c4/);

  // Live commit c4 itself passed while c5 is pending -> allowed (not behind c4).
  const atFloor = await selectReleaseCommit({
    commits,
    ledger: { web: { hash: "h1", sha: "c4" } },
    repository: "org/repo",
    token: "tok",
    fetchImpl: mockFetch({
      runs: [
        {
          id: 40,
          head_sha: "c4",
          head_branch: "main",
          event: "push",
          status: "completed",
          conclusion: "success",
        },
      ],
      jobsByRunId: {
        40: [{ name: "CI passed", status: "completed", conclusion: "success" }],
      },
    }),
  });
  assert.equal(atFloor.sha, "c4");
});

test("phone test status matches reusable prefixes, ignores skips, handles no runs and API errors", async () => {
  assert.equal(
    matchesJobName("Android phone tests", "Android phone tests"),
    true,
  );
  assert.equal(
    matchesJobName("x / Android phone tests", "Android phone tests"),
    true,
  );
  assert.equal(matchesJobName("iOS / iPhone tests", "iPhone tests"), true);
  assert.equal(matchesJobName("Not iPhone tests", "iPhone tests"), false);

  const iosHash = computeIosInputsHash({
    mobileOtaIos: "ota-1",
    mobileNativeIos: "native-1",
  });

  // Run 200: Android failed, iOS skipped (must NOT count as pass or fail).
  // Run 100: Android passed, iOS passed with iosHash.
  const status = await inspectDailyPhoneTests({
    repository: "org/repo",
    token: "tok",
    fetchImpl: async (input: URL | RequestInfo) => {
      const url = input instanceof Request ? input.url : String(input);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/workflows/release-daily.yml/runs")) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 200,
                head_branch: "main",
                status: "completed",
                head_sha: "sha2",
                html_url: "https://example.test/runs/200",
              },
              {
                id: 100,
                head_branch: "main",
                status: "completed",
                head_sha: "sha1",
                html_url: "https://example.test/runs/100",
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
                name: "daily / Android phone tests",
                status: "completed",
                conclusion: "failure",
              },
              {
                name: "iOS / iPhone tests",
                status: "completed",
                conclusion: "skipped",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (parsed.pathname.endsWith("/runs/100/jobs")) {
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
                steps: [
                  {
                    name: `iOS inputs hash: ${iosHash}`,
                    conclusion: "success",
                  },
                ],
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
  assert.equal(status.android.status, "failure");
  assert.equal(status.android.runUrl, "https://example.test/runs/200");
  assert.equal(status.ios.status, "success");
  assert.equal(status.ios.runUrl, "https://example.test/runs/100");
  assert.equal(status.ios.iosInputsHash, iosHash);

  const pauses = resolvePhoneTestPauses({ dailyStatus: status });
  assert.ok("mobile-ota-android" in pauses.paused);
  assert.equal("mobile-ota-ios" in pauses.paused, false);
  assert.match(pauses.summaryLines[0], /https:\/\/example\.test\/runs\/200/);

  // Same iOS inputs -> skip iPhone tests; changed iOS inputs -> run iPhone tests.
  assert.equal(
    shouldRunDailyIosTests({
      dailyStatus: status,
      currentIosInputsHash: iosHash,
    }).shouldRun,
    false,
  );
  assert.equal(
    shouldRunDailyIosTests({
      dailyStatus: status,
      currentIosInputsHash: computeIosInputsHash({
        mobileOtaIos: "ota-2",
        mobileNativeIos: "native-1",
      }),
    }).shouldRun,
    true,
  );

  const emptyStatus = await inspectDailyPhoneTests({
    repository: "org/repo",
    token: "tok",
    fetchImpl: async () =>
      new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 }),
  });
  assert.equal(emptyStatus.android.status, "none");
  assert.equal(emptyStatus.ios.status, "none");
  assert.deepEqual(
    resolvePhoneTestPauses({ dailyStatus: emptyStatus }).paused,
    {},
  );
  assert.equal(
    shouldRunDailyIosTests({
      dailyStatus: emptyStatus,
      currentIosInputsHash: iosHash,
    }).shouldRun,
    true,
  );

  // API error -> pause both OTA platforms with warnings; daily iPhone tests run.
  const errorStatus = await inspectDailyPhoneTests({
    repository: "org/repo",
    token: "tok",
    fetchImpl: async () => new Response("rate limited", { status: 503 }),
  });
  assert.ok(errorStatus.error);
  const errorPauses = resolvePhoneTestPauses({ dailyStatus: errorStatus });
  assert.ok("mobile-ota-android" in errorPauses.paused);
  assert.ok("mobile-ota-ios" in errorPauses.paused);
  assert.equal("mobile-native-android" in errorPauses.paused, false);
  assert.equal(errorPauses.warnings.length, 2);
  assert.equal(
    shouldRunDailyIosTests({
      dailyStatus: errorStatus,
      currentIosInputsHash: iosHash,
    }).shouldRun,
    true,
  );
});

test("findChangedHourlyTargets detects empty hourly runs without daily targets", () => {
  const hourlyHashes = Object.fromEntries(
    HOURLY_TARGET_IDS.map((id, i) => [id, `h-${i}`]),
  );
  const ledger = Object.fromEntries(
    HOURLY_TARGET_IDS.map((id) => [id, { hash: hourlyHashes[id], sha: "aaa" }]),
  );
  assert.deepEqual(
    findChangedHourlyTargets({ hourlyHashes, ledger, pausedTargets: {} }),
    [],
  );

  delete ledger.extension;
  assert.deepEqual(
    findChangedHourlyTargets({ hourlyHashes, ledger, pausedTargets: {} }),
    ["extension"],
  );
});
