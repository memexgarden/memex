import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { formatGithubOutputs, planRelease } from "./deploy/release/plan.mjs";
import {
  assertKnownTargetId,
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

test("client jobs allow an unscheduled backend but block a skipped scheduled deployment", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/release-pipeline.yml", import.meta.url),
    "utf8",
  );
  const guards = workflow
    .split("\n")
    .filter((line) => line.includes("needs.backend.result"));
  assert.equal(guards.length, 6);
  for (const guard of guards) {
    assert.match(
      guard,
      /!cancelled\(\) && \(needs.backend.result == 'success' \|\| needs.plan.outputs.backend_has_targets == 'false'\) && needs.plan.outputs.\w+_has_targets == 'true'/,
    );
    const expression = guard.split("${{")[1].split("}}")[0].trim();
    const target = expression.match(
      /outputs\.(\w+_has_targets) == 'true'/,
    )?.[1];
    assert.ok(target);
    function scheduled(result: string, backend: string) {
      return runInNewContext(
        expression,
        {
          cancelled: () => false,
          needs: {
            backend: { result },
            plan: {
              outputs: {
                backend_has_targets: backend,
                [String(target)]: "true",
              },
            },
          },
        },
        { timeout: 100 },
      );
    }
    assert.equal(scheduled("skipped", "true"), false);
    assert.equal(scheduled("skipped", "false"), true);
    assert.equal(scheduled("failure", "true"), false);
    assert.equal(scheduled("success", "true"), true);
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
