import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  changesExtensionOnly,
  parsePreviewParts,
  watchChange,
} from "./dev/preview-parts.mjs";

test("only a file that the web app does not use needs the extension", async () => {
  const needsExtension = (...files: string[]) =>
    changesExtensionOnly(process.cwd(), files);

  for (const file of [
    "client/touchpoints/extension/manifest.json",
    "client/src/features/core/live/setup-extension-backend-profiles.ts",
    "client/src/features/twitter/ui/twitter-content-script-logic.ts",
    // Imported as `standby.css?inline`.
    "client/src/features/in-page-ui/ui/standby/standby.css",
  ]) {
    assert.equal(await needsExtension(file), true, file);
  }
  assert.equal(
    await needsExtension(
      "client/src/features/self-hosting/ui/extension-pairing-page.tsx",
      "client/src/features/dashboard/logic/dashboard-background-logic.ts",
      "client/touchpoints/extension/content-script-shared.unit.test.ts",
      "server/src/runtime/self-hosted/index.ts",
    ),
    false,
  );
  assert.equal(await needsExtension(), false);
});

test("a person can name the parts of a preview", () => {
  assert.deepEqual(parsePreviewParts([]), []);
  assert.deepEqual(parsePreviewParts(["--", "extension", "extension"]), [
    "extension",
  ]);
  assert.deepEqual(parsePreviewParts(["all"]), ["web", "extension"]);
  assert.throws(() => parsePreviewParts(["extention"]), /Unknown preview part/);
});

function testRepository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "preview-parts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: root, stdio: "pipe" },
    );
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  return { root, git, write };
}

test("a running preview sees each edit that needs the extension", async (t) => {
  const { root, git, write } = testRepository(t);
  const manifest = "client/touchpoints/extension/manifest.json";
  git("init", "-b", "main");
  write(manifest, "1");
  write("server.ts", "1");
  write(".gitignore", "ignored.ts\n");
  // A clock that was wrong must not hide later edits.
  const future = new Date(Date.now() + 86_400_000);
  utimesSync(join(root, "server.ts"), future, future);
  git("add", ".");
  git("commit", "-m", "Start");
  git("checkout", "-b", "feature/change");

  const change = await watchChange(root);
  assert.equal(change.needsExtension, false);
  write("ignored.ts", "1");
  assert.deepEqual(await change.check(), {
    isEdited: false,
    needsExtension: false,
  });

  write("new.ts", "1");
  assert.deepEqual(await change.check(), {
    isEdited: true,
    needsExtension: false,
  });

  // Moved away and committed before the preview looks again.
  git("mv", manifest, "manifest.json");
  git("commit", "-m", "Move");
  assert.deepEqual(await change.check(), {
    isEdited: true,
    needsExtension: true,
  });
  assert.deepEqual(await change.check(), {
    isEdited: false,
    needsExtension: true,
  });
});

test("a preview sees an extension edit from during its start", async (t) => {
  const { root, git, write } = testRepository(t);
  git("init", "-b", "main");
  write("server.ts", "1");
  git("add", ".");
  git("commit", "-m", "Start");

  const change = await watchChange(root);
  write("client/touchpoints/extension/manifest.json", "1");

  assert.equal((await change.check()).needsExtension, true);
});

test("a preview builds the extension when it cannot read the change", async (t) => {
  const { root, git } = testRepository(t);
  git("init", "-b", "work");
  assert.equal((await watchChange(root)).needsExtension, true);
});
