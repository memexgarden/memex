import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import test from "node:test";
import {
  findNewerLiveTargets,
  formatGithubOutputs,
  planRelease,
} from "./deploy/release/plan.mjs";
import {
  assertKnownTargetId,
  HOURLY_TARGET_IDS,
  PAUSED_TARGETS,
  RELEASE_TARGET_IDS,
} from "./deploy/release/targets.mjs";

const ALL_HASHES = Object.fromEntries(
  RELEASE_TARGET_IDS.map((id, index) => [id, `hash-${index}-new`]),
);

function liveLedger(): Record<string, { hash: string; sha: string }> {
  return Object.fromEntries(
    RELEASE_TARGET_IDS.map((id) => [id, { hash: ALL_HASHES[id], sha: "111" }]),
  );
}

test("schedules nothing when every target matches the ledger", () => {
  const ledger = liveLedger();
  const plan = planRelease({ currentHashes: ALL_HASHES, ledger });
  assert.deepEqual(plan.scheduled, {});
  assert.deepEqual(plan.dropped, []);
  for (const map of Object.values(plan.workflows)) {
    assert.deepEqual(map, {});
  }
});

test("schedules every target whose hash changed", () => {
  const ledger = liveLedger();
  ledger.sdk = { hash: "old-sdk-hash", sha: "111" };
  delete ledger["plugin-chatgpt"];
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    pausedTargets: {},
  });

  assert.deepEqual(plan.workflows.backend, {});
  assert.deepEqual(plan.workflows.sdk, { sdk: ALL_HASHES.sdk });
  assert.deepEqual(plan.workflows.agentPlugins, {
    "plugin-chatgpt": ALL_HASHES["plugin-chatgpt"],
  });
  assert.deepEqual(plan.workflows.extension, {});
  assert.deepEqual(plan.workflows.obsidian, {});
});

test("leaves out a changed target while its releases are paused", () => {
  const ledger = liveLedger();
  for (const id of ["sdk", "plugin-claude", "plugin-grok"]) {
    delete ledger[id];
  }
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    pausedTargets: { extension: "issue-1", sdk: "issue-2" },
  });

  assert.deepEqual(plan.scheduled, {
    "plugin-claude": ALL_HASHES["plugin-claude"],
    "plugin-grok": ALL_HASHES["plugin-grok"],
  });
  assert.deepEqual(plan.workflows.sdk, {});
  // The unchanged extension has nothing to ship, so the plan does not list it.
  assert.deepEqual(plan.dropped, [
    { target: "sdk", reason: "paused, see issue-2" },
  ]);
});

test("pauses only known targets", () => {
  for (const id of Object.keys(PAUSED_TARGETS)) assertKnownTargetId(id);
});

test("a rehearsal schedules every target on its own, even when live", () => {
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger: liveLedger(),
    rehearsal: true,
  });

  assert.deepEqual(plan.scheduled, ALL_HASHES);
  assert.deepEqual(plan.dropped, []);
  assert.deepEqual(plan.workflows.mobileNative, {
    "mobile-native-ios": ALL_HASHES["mobile-native-ios"],
    "mobile-native-android": ALL_HASHES["mobile-native-android"],
  });
  assert.deepEqual(plan.workflows.mobileOta, {
    "mobile-ota-ios": ALL_HASHES["mobile-ota-ios"],
    "mobile-ota-android": ALL_HASHES["mobile-ota-android"],
  });
});

test("drops mobile-ota-<platform> when mobile-native-<platform> ships", () => {
  const ledger = {
    "mobile-native-android": {
      hash: ALL_HASHES["mobile-native-android"],
      sha: "111",
    },
  };
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    pausedTargets: {},
  });

  // The native job also records the bundle it ships for the update target.
  assert.deepEqual(plan.workflows.mobileNative, {
    "mobile-native-ios": ALL_HASHES["mobile-native-ios"],
    "mobile-ota-ios": ALL_HASHES["mobile-ota-ios"],
  });
  assert.deepEqual(plan.workflows.mobileOta, {
    "mobile-ota-android": ALL_HASHES["mobile-ota-android"],
  });
  assert.deepEqual(plan.dropped, [
    { target: "mobile-ota-ios", reason: "superseded by mobile-native-ios" },
  ]);
});

test("formats workflow outputs for GITHUB_OUTPUT", () => {
  const ledger = liveLedger();
  for (const id of ["web", "backend-auth", "extension", "plugin-grok"]) {
    delete ledger[id];
  }
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    pausedTargets: {},
  });
  const lines = formatGithubOutputs({ plan, currentHashes: ALL_HASHES });
  const map = Object.fromEntries(
    lines.map((line) => {
      const idx = line.indexOf("=");
      return [line.slice(0, idx), line.slice(idx + 1)];
    }),
  );

  assert.equal(map.backend_target_ids, "web,backend-auth");
  assert.deepEqual(JSON.parse(map.backend_targets), {
    web: ALL_HASHES.web,
    "backend-auth": ALL_HASHES["backend-auth"],
  });
  assert.equal(map.backend_has_targets, "true");
  assert.equal(map.extension_has_targets, "true");
  assert.equal(map.obsidian_has_targets, "false");
  assert.equal(map.agent_plugins_has_targets, "true");
  assert.deepEqual(JSON.parse(map.agent_plugins_targets), {
    "plugin-grok": ALL_HASHES["plugin-grok"],
  });
  assert.deepEqual(JSON.parse(map.hashes), ALL_HASHES);
});

test("native changes redeploy the website until publication succeeds", () => {
  const ledger = liveLedger();
  delete ledger["self-hosted"];
  const paused = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    pausedTargets: { web: "maintenance" },
  });
  assert.deepEqual(paused.scheduled, {});
  assert.equal(paused.dropped[0].target, "self-hosted");
  const plan = planRelease({ currentHashes: ALL_HASHES, ledger });
  assert.deepEqual(plan.workflows.backend, { web: ALL_HASHES.web });
  assert.deepEqual(plan.workflows.selfHosted, {
    "self-hosted": ALL_HASHES["self-hosted"],
  });
  assert.deepEqual(
    planRelease({ currentHashes: ALL_HASHES, ledger, selfHostedEnabled: false })
      .scheduled,
    {},
  );
  assert.throws(
    () =>
      planRelease({
        currentHashes: ALL_HASHES,
        ledger: liveLedger(),
        selfHostedEnabled: false,
      }),
    /Cannot disable/,
  );
});

test("a pending native check leaves normal hosted and client changes independent", () => {
  const ledger = liveLedger();
  delete ledger["self-hosted"];
  delete ledger.extension;
  const plan = () =>
    planRelease({ currentHashes: ALL_HASHES, ledger, waitForCandidate: true })
      .scheduled;
  assert.deepEqual(plan(), { extension: ALL_HASHES.extension });
  delete ledger.web;
  assert.deepEqual(plan(), {
    web: ALL_HASHES.web,
    extension: ALL_HASHES.extension,
  });
});

type GateJob = {
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: Record<string, string>;
  outputs?: Record<string, string>;
};

const pipeline: { jobs: Record<string, GateJob> } = parse(
  readFileSync(
    new URL("../.github/workflows/release-pipeline.yml", import.meta.url),
    "utf8",
  ),
);

/** Whether a job runs. Jobs that `results` leaves out were skipped. */
function runs(
  job: string,
  {
    results = {},
    outputs = {},
    inputs = {},
  }: {
    results?: Record<string, string>;
    outputs?: Record<string, string>;
    inputs?: Record<string, boolean>;
  },
) {
  const { if: condition, needs } = pipeline.jobs[job]!;
  const names = [needs ?? []].flat();
  const value: unknown = runInNewContext(
    condition!
      .replace(/^\$\{\{|\}\}$/g, "")
      .replaceAll("-hosted.result", "Hosted.result"),
    {
      cancelled: () => false,
      inputs,
      needs: Object.fromEntries(
        names.map((name) => [
          name.replace("-hosted", "Hosted"),
          {
            result: results[name] ?? (name === "plan" ? "success" : "skipped"),
            outputs: name === "plan" ? outputs : {},
          },
        ]),
      ),
    },
    { timeout: 100 },
  );
  // GitHub also runs a job only when the value is truthy.
  return Boolean(value);
}

const CLIENTS = [
  "mobile-ota",
  "mobile-native",
  "extension",
  "obsidian",
  "sdk",
  "agent-plugins",
];

test("no job deploys unless the full suite passed on the released commit", () => {
  const { suite } = pipeline.jobs;
  assert.equal(suite!.uses, "./.github/workflows/black-box-run.yml");
  // Without `groups`, the called workflow runs all of them.
  assert.deepEqual(suite!.with, { sha: "${{ needs.plan.outputs.sha }}" });
  assert.equal(suite!.if, "${{ needs.plan.outputs.has_targets == 'true' }}");

  const hasTargets = (planned: Record<string, string>): unknown =>
    runInNewContext(
      pipeline.jobs.plan!.outputs!.has_targets!.replace(/^\$\{\{|\}\}$/g, ""),
      {
        contains: (text: string, part: string) => text.includes(part),
        // As GitHub writes it.
        toJSON: (value: unknown) => JSON.stringify(value, null, 2),
        steps: { plan: { outputs: planned } },
      },
    );
  assert.equal(hasTargets({ sdk_has_targets: "true" }), true);
  assert.equal(hasTargets({ sdk_has_targets: "false", hashes: "{}" }), false);
  // An empty hour has no plan.
  assert.equal(hasTargets({}), false);

  const outputs = { has_targets: "true", backend_has_targets: "true" };
  const noBackend = { ...outputs, backend_has_targets: "false" };
  for (const result of ["failure", "cancelled", "skipped"]) {
    const results = { suite: result };
    assert.equal(runs("backend", { results, outputs }), false, result);
    assert.equal(
      runs("clients", { results, outputs: noBackend }),
      false,
      result,
    );
  }
  const passed = { suite: "success" };
  assert.equal(runs("backend", { results: passed, outputs }), true);
  assert.equal(runs("clients", { results: passed, outputs: noBackend }), true);

  // A new job that ships something must wait for the suite too.
  const testing = ["plan", "suite", "installer-rehearsal", "self-hosted"];
  assert.deepEqual(
    Object.keys(pipeline.jobs).toSorted(),
    [...testing, "backend", "clients", ...CLIENTS].toSorted(),
  );
});

test("client jobs allow an unscheduled backend but block a skipped scheduled deployment", () => {
  const clients = (backend: string, scheduled: string) =>
    runs("clients", {
      results: { suite: "success", backend },
      outputs: { has_targets: "true", backend_has_targets: scheduled },
    });
  assert.equal(clients("skipped", "true"), false);
  assert.equal(clients("skipped", "false"), true);
  assert.equal(clients("failure", "true"), false);
  assert.equal(clients("success", "true"), true);
  for (const job of CLIENTS) {
    assert.deepEqual(pipeline.jobs[job]!.needs, ["plan", "clients"], job);
    const output = `${job.replace("-", "_")}_has_targets`;
    const run = (result: string, scheduled: string) =>
      runs(job, {
        results: { clients: result },
        outputs: { [output]: scheduled },
      });
    assert.equal(run("success", "true"), true, job);
    assert.equal(run("success", "false"), false, job);
    assert.equal(run("skipped", "true"), false, job);
  }
});

test("a pause after native preparation defers the installer without reporting a failed publication", () => {
  const ledger = liveLedger();
  delete ledger["self-hosted"];
  for (const target of ["web", "self-hosted"]) {
    for (const waitForCandidate of [false, true]) {
      const plan = planRelease({
        currentHashes: ALL_HASHES,
        ledger,
        preparedHash: ALL_HASHES["self-hosted"],
        pausedTargets: { [target]: "maintenance" },
        waitForCandidate,
      });
      assert.deepEqual(plan.scheduled, {});
      assert.equal(plan.dropped[0].target, "self-hosted");
    }
  }
});

test("hourly cadence schedules only hourly targets and defers daily targets", () => {
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger: {},
    cadence: "hourly",
    pausedTargets: {},
  });

  const expectedDeferred = RELEASE_TARGET_IDS.filter(
    (id) => !HOURLY_TARGET_IDS.includes(id),
  );
  assert.deepEqual(
    plan.deferred.map((item) => item.target),
    expectedDeferred,
  );
  for (const item of plan.deferred) {
    assert.match(item.reason, /deferred to daily/);
  }
  assert.deepEqual(plan.workflows.obsidian, {});
  assert.deepEqual(plan.workflows.sdk, {});
  assert.deepEqual(plan.workflows.agentPlugins, {});
  assert.deepEqual(plan.workflows.mobileNative, {});
  assert.equal(plan.workflows.extension.extension, ALL_HASHES.extension);
  assert.equal(plan.workflows.backend.web, ALL_HASHES.web);
  // Both native fingerprints changed (empty ledger), so both OTA targets are dropped.
  assert.deepEqual(plan.workflows.mobileOta, {});
  assert.deepEqual(plan.dropped, [
    {
      target: "mobile-ota-ios",
      reason: "superseded by mobile-native-ios (deferred to daily)",
    },
    {
      target: "mobile-ota-android",
      reason: "superseded by mobile-native-android (deferred to daily)",
    },
  ]);
});

test("hourly cadence drops only the OTA platform whose native fingerprint changed", () => {
  const ledger = liveLedger();
  delete ledger["mobile-native-ios"];
  delete ledger["mobile-ota-ios"];
  delete ledger["mobile-ota-android"];
  delete ledger.obsidian;

  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    cadence: "hourly",
    pausedTargets: {},
  });

  assert.deepEqual(plan.workflows.mobileNative, {});
  assert.deepEqual(plan.workflows.mobileOta, {
    "mobile-ota-android": ALL_HASHES["mobile-ota-android"],
  });
  assert.deepEqual(plan.dropped, [
    {
      target: "mobile-ota-ios",
      reason: "superseded by mobile-native-ios (deferred to daily)",
    },
  ]);
  assert.deepEqual(
    plan.deferred.map((item) => item.target),
    ["mobile-native-ios", "obsidian"],
  );
});

test("daily and all cadences schedule every changed target and rehearsal ignores cadence", () => {
  const ledger = liveLedger();
  delete ledger.obsidian;
  delete ledger["mobile-native-android"];

  for (const cadence of ["daily", "all"] as const) {
    const plan = planRelease({
      currentHashes: ALL_HASHES,
      ledger,
      cadence,
      pausedTargets: {},
    });
    assert.deepEqual(plan.deferred, []);
    assert.deepEqual(plan.workflows.obsidian, {
      obsidian: ALL_HASHES.obsidian,
    });
    assert.equal(
      plan.workflows.mobileNative["mobile-native-android"],
      ALL_HASHES["mobile-native-android"],
    );
  }

  const rehearsal = planRelease({
    currentHashes: ALL_HASHES,
    ledger: liveLedger(),
    cadence: "hourly",
    rehearsal: true,
  });
  assert.deepEqual(rehearsal.scheduled, ALL_HASHES);
  assert.deepEqual(rehearsal.deferred, []);
  assert.deepEqual(rehearsal.dropped, []);
});

test("phonePausedTargets pauses affected mobile targets without blocking other targets", () => {
  const ledger = liveLedger();
  delete ledger["mobile-ota-android"];
  delete ledger["mobile-ota-ios"];
  delete ledger.extension;

  const hourly = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    cadence: "hourly",
    phonePausedTargets: {
      "mobile-ota-android":
        "paused because newest completed Android phone tests failed (https://example.test/runs/1)",
    },
  });
  assert.deepEqual(hourly.workflows.mobileOta, {
    "mobile-ota-ios": ALL_HASHES["mobile-ota-ios"],
  });
  assert.deepEqual(hourly.workflows.extension, {
    extension: ALL_HASHES.extension,
  });
  assert.deepEqual(hourly.dropped, [
    {
      target: "mobile-ota-android",
      reason:
        "paused because newest completed Android phone tests failed (https://example.test/runs/1)",
    },
  ]);

  delete ledger["mobile-native-android"];
  const daily = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    cadence: "daily",
    phonePausedTargets: {
      "mobile-native-android": "Android phone tests failure in this daily run",
      "mobile-ota-android": "Android phone tests failure in this daily run",
    },
  });
  assert.deepEqual(daily.workflows.mobileNative, {});
  assert.deepEqual(daily.workflows.mobileOta, {
    "mobile-ota-ios": ALL_HASHES["mobile-ota-ios"],
  });
  assert.deepEqual(daily.workflows.extension, {
    extension: ALL_HASHES.extension,
  });
});

test("rejects unknown cadence and reports needs_native_prepare accurately", () => {
  assert.throws(
    () => planRelease({ currentHashes: ALL_HASHES, cadence: "weekly" }),
    /Unknown release cadence/,
  );

  const ledger = liveLedger();
  delete ledger["self-hosted"];
  const waiting = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    waitForCandidate: true,
  });
  assert.equal(waiting.needsNativePrepare, true);
  assert.ok(
    formatGithubOutputs({ plan: waiting, currentHashes: ALL_HASHES }).includes(
      "needs_native_prepare=true",
    ),
  );

  const unchanged = planRelease({
    currentHashes: ALL_HASHES,
    ledger: liveLedger(),
    waitForCandidate: true,
  });
  assert.equal(unchanged.needsNativePrepare, false);
  assert.ok(
    formatGithubOutputs({
      plan: unchanged,
      currentHashes: ALL_HASHES,
    }).includes("needs_native_prepare=false"),
  );
});

test("a daily release never puts an older commit over a newer live one", () => {
  const ledger = Object.fromEntries(
    RELEASE_TARGET_IDS.map((id) => [id, { hash: "live", sha: "older" }]),
  );
  ledger.web = { hash: "live", sha: "newer" };
  ledger["backend-auth"] = { hash: "live", sha: "newer" };
  const newerLiveTargets = findNewerLiveTargets({
    ledger,
    sha: "tested",
    isAncestor: (ancestor: string, commit: string) =>
      ancestor === "tested" && commit === "newer",
  });
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    cadence: "daily",
    pausedTargets: {},
    newerLiveTargets,
  });
  assert.deepEqual(
    plan.dropped
      .filter(({ reason }) => reason === "a newer commit is live")
      .map(({ target }) => target)
      .toSorted(),
    ["backend-auth", "self-hosted", "web"],
  );
  for (const target of ["web", "self-hosted", "backend-auth"]) {
    assert.ok(!(target in plan.scheduled), target);
  }
  assert.ok("backend-rest" in plan.scheduled);
  assert.ok("mobile-native-ios" in plan.scheduled);
});

test("a daily store build does not record an older OTA hash over a newer live OTA update", () => {
  const ledger = liveLedger();
  ledger["mobile-native-ios"] = { hash: "old-native-ios", sha: "older" };
  ledger["mobile-ota-ios"] = { hash: "newer-ota-ios", sha: "newer" };
  ledger["mobile-native-android"] = {
    hash: "old-native-android",
    sha: "older",
  };
  ledger["mobile-ota-android"] = { hash: "old-ota-android", sha: "older" };

  const newerLiveTargets = findNewerLiveTargets({
    ledger,
    sha: "tested",
    isAncestor: (ancestor: string, commit: string) =>
      ancestor === "tested" && commit === "newer",
  });
  const plan = planRelease({
    currentHashes: ALL_HASHES,
    ledger,
    cadence: "daily",
    pausedTargets: {},
    newerLiveTargets,
  });

  assert.deepEqual(plan.workflows.mobileNative, {
    "mobile-native-ios": ALL_HASHES["mobile-native-ios"],
    "mobile-native-android": ALL_HASHES["mobile-native-android"],
    "mobile-ota-android": ALL_HASHES["mobile-ota-android"],
  });
  assert.equal("mobile-ota-ios" in plan.workflows.mobileNative, false);
});
