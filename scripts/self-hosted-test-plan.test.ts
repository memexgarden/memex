import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { planSelfHostedTest } from "./ci/self-hosted-test/plan.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/self-hosted-test.yml", import.meta.url),
  "utf8",
);

describe("a change selects the self-hosted release test", () => {
  const setup = (t: { after: (clean: () => void) => void }) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "self-hosted-plan-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: root, stdio: "pipe" },
      );
    const commit = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
      git("add", ".");
      git("commit", "--no-gpg-sign", "--no-verify", "-m", "change");
    };
    git("init", "-q");
    commit("README.md", "start");
    return { root, commit };
  };

  test("each part of the setup and of the test counts", async (t) => {
    const { root, commit } = setup(t);
    for (const file of [
      "server/launcher/systemd.mjs",
      "server/src/features/self-hosting/runtime/config.ts",
      "server/services/railway/postgres/start.sh",
      "client/touchpoints/self-hosting/install.sh",
      "client/touchpoints/self-hosting/railway/railway.ts",
      "scripts/build-tools/website-installer.ts",
      "scripts/website-installer.test.ts",
      "scripts/ci/self-hosted-test/linux.sh",
      "testing/e2e/self-hosted/save-note.e2e.ts",
      ".github/workflows/self-hosted-test.yml",
      ".github/actions/self-hosted-test-setup/action.yml",
    ]) {
      commit(file, "changed");
      const key = await planSelfHostedTest({ root, base: "HEAD^1" });
      assert.match(key, /^self-hosted-passed-[0-9a-f]{64}$/, file);
    }
  });

  test("the product and other files do not count, and the same files give the same key", async (t) => {
    const { root, commit } = setup(t);
    for (const file of [
      "docs/agents/ci.md",
      "client/touchpoints/self-hosting/README.md",
      "client/touchpoints/mobile/app.config.ts",
      "client/src/app.tsx",
      "client/touchpoints/extension/background.ts",
      "common/features/core/types.ts",
      "server/src/index.ts",
      "server/src/features/self-hosting/runtime/config.test.ts",
      "server/database/migrations/m1_example.sql",
      "testing/e2e/extension/fixtures.ts",
      "testing/e2e/captures/example.json",
    ]) {
      commit(file, "changed");
      assert.equal(
        await planSelfHostedTest({ root, base: "HEAD^1" }),
        "",
        file,
      );
    }
    commit("server/launcher/systemd.mjs", "one");
    const key = await planSelfHostedTest({ root, base: "HEAD^1" });
    commit("docs/agents/ci.md", "again");
    assert.equal(await planSelfHostedTest({ root, base: "HEAD~2" }), key);
    commit("server/launcher/systemd.mjs", "two");
    commit("server/launcher/systemd.mjs", "one");
    assert.notEqual(await planSelfHostedTest({ root, base: "HEAD^1" }), key);
  });

  test("a base that does not exist fails", async (t) => {
    const { root } = setup(t);
    await assert.rejects(planSelfHostedTest({ root, base: "HEAD^1" }));
  });
});

// A pull request of a fork changes and runs this workflow.
test("the test gets no secret, no environment and no token that can write", () => {
  assert.doesNotMatch(workflow, /\bsecrets\b|^ *environment:/m);
  assert.deepEqual(workflow.match(/^ *permissions:\n(?: +.*\n)+/gm), [
    "permissions:\n  contents: read\n",
  ]);
  const checkouts = workflow.match(/uses: actions\/checkout@/g) ?? [];
  const without = workflow.match(/persist-credentials: false/g) ?? [];
  assert.equal(checkouts.length, without.length);
});
