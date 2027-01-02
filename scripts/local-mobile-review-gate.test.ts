import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mobileRoot } from "./deploy/release/mobile-closure.mjs";
import { computeNativeFingerprints } from "./deploy/release/mobile-fingerprint.mjs";
import {
  computePassKey,
  finishPassedRun,
  hashReviewInputs,
  readPassCache,
  SHARE_SCENARIO_PATH,
} from "./dev/local-mobile-review-plan.mjs";
import { git, pullRequest, setup, withPull } from "./pr-ship-fixture.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("a run fails and records no pass when the app, the share screen or a phone test changed meanwhile", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mobile-review-inputs-"));
  const cacheDir = path.join(root, ".cache/local-mobile-review");
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const app = `${mobileRoot}/index.js`;
  const inputs = [
    app,
    "common/src/used.ts",
    "common/src/features/mobile-saved-page/utils/bridge-protocol.ts",
    SHARE_SCENARIO_PATH,
  ];
  try {
    git(root, "init", "--initial-branch=main");
    mkdirSync(path.join(root, mobileRoot, "app"), { recursive: true });
    mkdirSync(path.join(root, mobileRoot, "src"), { recursive: true });
    for (const file of inputs) write(file, "// tested\n");
    const imports = 'import "@app/common/used";\n';
    write(app, imports);
    write(".gitignore", ".cache\nnode_modules\n");
    // Expo needs an installed app, so this package reads one native file.
    write(
      "node_modules/@expo/fingerprint/index.js",
      `exports.createFingerprintAsync = async (project) => ({
        hash: require("node:fs").readFileSync(project + "/plugins/native.js", "utf8"),
      });\n`,
    );
    const nativeFile = `${mobileRoot}/plugins/native.js`;
    write(nativeFile, "tested");
    git(root, "add", ".");
    git(root, "commit", "-m", "Start");
    const platforms = ["ios", "android"];
    const exitCodeAfter = async (
      duringRun: () => void,
      mode = "full",
      platform = "ios",
    ) => {
      const scenarios = mode === "selected" ? [SHARE_SCENARIO_PATH] : [];
      const passKey = computePassKey({
        scenarios,
        mode,
        platforms,
        nativeFingerprints: await computeNativeFingerprints(root),
        ...hashReviewInputs(root),
      });
      duringRun();
      return finishPassedRun({
        repoRoot: root,
        cacheDir,
        passKey,
        mode,
        platforms,
        scenarios,
        platform,
        record: {},
        log: () => {},
      });
    };
    for (const file of inputs) {
      const afterCommit = await exitCodeAfter(() => {
        write(file, `${imports}// committed during the run\n`);
        git(root, "commit", "-am", "Change");
      });
      assert.equal(afterCommit, 1, file);
      const afterEdit = await exitCodeAfter(() =>
        write(file, `${imports}// edited during the run\n`),
      );
      assert.equal(afterEdit, 1, file);
      assert.deepEqual(readPassCache(cacheDir).passes, {});
    }
    for (const file of [
      "client/touchpoints/in-page-runtimes/sidebar-runtime/core.tsx",
      "testing/e2e/fixtures-backend.ts",
      "testing/e2e/mobile/fixtures.ts",
      "testing/e2e/mobile/local-device-provider.ts",
      "testing/e2e/mobile/scripts/android-helpers.mjs",
      "e2e.mobile.config.ts",
      "e2e.memex-mobile.config.ts",
    ]) {
      const afterEdit = await exitCodeAfter(
        () => write(file, "// edited during the run\n"),
        "selected",
      );
      assert.equal(afterEdit, 1, file);
    }
    const afterNativeEdit = await exitCodeAfter(() =>
      write(nativeFile, "edited during the run"),
    );
    assert.equal(afterNativeEdit, 1);
    assert.deepEqual(readPassCache(cacheDir).passes, {});
    const otherScenario = () =>
      write("testing/e2e/mobile/other.e2e.ts", "// changed\n");
    assert.equal(await exitCodeAfter(otherScenario, "selected"), 1);
    assert.equal(await exitCodeAfter(() => {}, "selected"), null);
    assert.deepEqual(readPassCache(cacheDir).passes, {});
    assert.equal(await exitCodeAfter(() => {}, "selected", "android"), 0);
    assert.deepEqual(
      Object.values<{ scenarios: string[] }>(readPassCache(cacheDir).passes)[0]
        ?.scenarios,
      [SHARE_SCENARIO_PATH],
    );
    assert.equal(Object.keys(readPassCache(cacheDir).passes).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [name, isDraft] of [
  ["pr:ship", true],
  ["pr:push", false],
] as const) {
  test(`${name} publishes only after the affected checks pass, without phone tests`, (t) => {
    const x = setup(t);
    // Only the Memex publication commands ask GitHub about the merge queue.
    const gh = path.join(x.root, "../bin/gh");
    renameSync(gh, gh + "-base");
    writeFileSync(
      gh,
      `#!/bin/sh
case "$*" in
  *" graphql "*) printf "gh %s\\n" "$*" >> "$CALLS"; printf "%s" "$GRAPHQL";;
  *) exec "$0-base" "$@";;
esac
`,
      { mode: 0o755 },
    );
    const { scripts } = JSON.parse(
      readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    // The guard in both commands refuses a branch outside a linked worktree.
    const change = path.join(x.root, "../change");
    git(x.root, "switch", "main");
    git(x.root, "worktree", "add", change, "feature/trial");
    mkdirSync(path.join(change, "scripts/dev"));
    cpSync(
      path.join(repoRoot, "scripts/dev/memex-change.mjs"),
      path.join(change, "scripts/dev/memex-change.mjs"),
    );
    for (const file of ["release.mjs", "release-timing.mjs"]) {
      cpSync(
        path.join(repoRoot, "scripts/dev", file),
        path.join(change, "scripts/dev", file),
      );
    }
    for (const file of [
      "memex-draft-ci-checks.ts",
      "memex-merge-queue.ts",
      "migration-order.ts",
      "../server/scripts/database/migration-plan.mjs",
      "queued-review.ts",
      "agent-review-shared.ts",
      "agent-review-constants.ts",
    ]) {
      cpSync(
        path.join(repoRoot, "scripts", file),
        path.join(change, "scripts", file),
      );
    }
    // The commands must not start the phone tests.
    writeFileSync(
      path.join(change, "scripts/dev/local-mobile-review.mjs"),
      "process.exit(1);\n",
    );
    git(change, "add", ".");
    git(change, "commit", "-m", "Add the phone tests");
    const head = git(change, "rev-parse", "HEAD");
    const remoteBranch = () =>
      git(
        x.origin,
        "for-each-ref",
        "--format=%(objectname)",
        "refs/heads/feature/trial",
      );
    const queue = {
      viewerPermission: "WRITE",
      pullRequest: {
        state: "OPEN",
        isDraft: false,
        headRefOid: head,
        isMergeQueueEnabled: true,
        isInMergeQueue: true,
      },
    };
    const publish = (failingStep = "") =>
      spawnSync("sh", ["-c", scripts[name]!], {
        cwd: change,
        encoding: "utf8",
        env: {
          ...process.env,
          ...withPull,
          PATH: `${path.join(x.root, "../bin")}${path.delimiter}${process.env.PATH}`,
          CALLS: path.join(x.root, "../calls"),
          PULLS: pullRequest(isDraft, head),
          VISIBILITY: "PRIVATE",
          FAIL_RUN: failingStep,
          GRAPHQL: JSON.stringify({ data: { repository: queue } }),
        },
      });

    const failed = publish("run ci:local:affected");
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.equal(remoteBranch(), "");
    assert.match(x.calls(), /^run ci:local:affected$/m);
    assert.match(x.calls(), /^run review:local$/m);
    assert.doesNotMatch(
      x.calls(),
      /run ci:checks|agent-review-local-pass|gh pr ready/,
    );

    const passed = publish();
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.equal(remoteBranch(), head);
    assert.equal(
      x
        .calls()
        .split("\n")
        .filter((line) => line === "run review:local").length,
      1,
      x.calls(),
    );
    assert.match(passed.stdout, /The pull request is in the merge queue/);

    queue.pullRequest.isInMergeQueue = false;
    queue.pullRequest.state = "CLOSED";
    const lost = publish();
    assert.equal(lost.status, 1, lost.stdout + lost.stderr);
    assert.match(lost.stderr, /NOT IN THE MERGE QUEUE/);
  });
}
