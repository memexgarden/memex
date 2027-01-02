import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeBuildKey, sha256 } from "./dev/local-mobile-review-plan.mjs";
import { cacheBuild, restoreBuild } from "./dev/mobile-build-cache.mjs";

import { nativeBuildKey } from "./dev/mobile-build-inputs.mjs";
import { shareableNamespace } from "../testing/e2e/mobile/scripts/app-namespace.mjs";

function fixture(t: test.TestContext, platform = "android") {
  const temp = mkdtempSync(path.join(os.tmpdir(), "mobile-cache-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, platform);
  const appPath = path.join(
    temp,
    platform === "ios" ? "Memex.app" : "memex.apk",
  );
  const source =
    platform === "ios" ? path.join(appPath, "main.jsbundle") : appPath;
  if (platform === "ios") mkdirSync(appPath);
  writeFileSync(source, "original");
  const nativeKey = sha256(platform);
  const buildKey = sha256("bundle").slice(0, 24);
  return { root, appPath, nativeKey, buildKey };
}

test("only local test builds with a public key can be shared", () => {
  const key = "mx_publishable_" + "a".repeat(32);
  assert.ok(shareableNamespace("http://localhost:9500", key));
  for (const url of [
    "https://memex.garden",
    "http://localhost:9500@memex.garden",
    "http://localhost:9500/?token=x",
  ]) {
    assert.equal(shareableNamespace(url, key), false);
  }
  assert.equal(
    shareableNamespace("http://localhost:9500", "mx_secret_" + "a".repeat(32)),
    false,
  );
});

for (const platform of ["ios", "android"]) {
  test(
    platform +
      " reuses exact builds, swaps JavaScript or namespace and rebuilds on native changes",
    (t) => {
      const f = fixture(t, platform);
      const input = {
        platform,
        nativeFingerprint: "same",
        nativeKey: f.nativeKey,
        bundleHash: "first",
        baseUrl: "http://localhost:9500",
        publishableKeyHash: "first",
      };
      f.buildKey = computeBuildKey(input);
      assert.equal(restoreBuild(f), "full");
      cacheBuild(f);
      rmSync(f.appPath, { recursive: true });
      assert.equal(restoreBuild(f), "reuse");
      for (const delta of [
        { bundleHash: "different" },
        { baseUrl: "http://localhost:9501" },
        { publishableKeyHash: "different" },
      ]) {
        assert.equal(
          restoreBuild({
            ...f,
            buildKey: computeBuildKey({ ...input, ...delta }),
          }),
          "swap",
        );
      }
      const nativeKey = sha256("different tools");
      assert.notEqual(computeBuildKey({ ...input, nativeKey }), f.buildKey);
      assert.equal(restoreBuild({ ...f, nativeKey }), "full");
      rmSync(f.appPath, { recursive: true });
      const entry = path.join(f.root, readdirSync(f.root)[0]);
      rmSync(path.join(entry, path.basename(f.appPath)), { recursive: true });
      assert.equal(restoreBuild(f), "full");
    },
  );
}

test("two publishers leave one complete app", async (t) => {
  const f = fixture(t);
  const other = path.join(f.root, "..", "other", "memex.apk");
  mkdirSync(path.dirname(other));
  writeFileSync(other, "second");
  const publish = async (appPath: string) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {cacheBuild} from "${new URL("./dev/mobile-build-cache.mjs", import.meta.url)}";cacheBuild(${JSON.stringify({ ...f, appPath })})`,
      ],
      { stdio: "inherit" },
    );
    assert.equal((await once(child, "exit"))[0], 0);
  };
  await Promise.all([publish(f.appPath), publish(other)]);
  assert.equal(readdirSync(f.root).length, 1);
  assert.equal(restoreBuild(f), "reuse");
  assert.ok(["original", "second"].includes(readFileSync(f.appPath, "utf8")));
});

test("pruning keeps the three newest builds and leaves work in progress alone", (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.root, ".writing"), { recursive: true });
  for (let n = 0; n < 6; n++) {
    cacheBuild({ ...f, buildKey: n.toString().padStart(24, "0") });
  }
  assert.equal(readdirSync(f.root).length, 4);
  assert.ok(readdirSync(f.root).includes(".writing"));
  assert.equal(restoreBuild({ ...f, buildKey: "0".repeat(24) }), "swap");
  assert.equal(
    restoreBuild({ ...f, buildKey: "5".padStart(24, "0") }),
    "reuse",
  );
});

test("tool, version, native source and build script changes each invalidate a build", (t) => {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), "mobile-inputs-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet", repoRoot]);
  const version = path.join(repoRoot, "config/release-version.json");
  const script = path.join(
    repoRoot,
    "testing/e2e/mobile/scripts/build-app.mjs",
  );
  for (const file of [version, script]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      readFileSync(
        new URL("../" + path.relative(repoRoot, file), import.meta.url),
      ),
    );
  }
  const input = { repoRoot, platform: "ios", nativeFingerprint: "original" };
  const key = nativeBuildKey(input, ["Xcode 26"]);
  assert.notEqual(key, nativeBuildKey(input, ["Xcode 27"]));
  assert.notEqual(
    key,
    nativeBuildKey({ ...input, nativeFingerprint: "changed" }, ["Xcode 26"]),
  );
  const config = JSON.parse(readFileSync(version, "utf8"));
  config.mobileApp.ios.buildNumber = String(
    Number(config.mobileApp.ios.buildNumber) + 1,
  );
  writeFileSync(version, JSON.stringify(config));
  const next = nativeBuildKey(input, ["Xcode 26"]);
  assert.notEqual(key, next);
  writeFileSync(script, "");
  assert.notEqual(next, nativeBuildKey(input, ["Xcode 26"]));
});

test("a damaged copy cannot be used for a swap", (t) => {
  const f = fixture(t);
  cacheBuild(f);
  writeFileSync(
    path.join(f.root, readdirSync(f.root)[0], "memex.apk"),
    "damaged",
  );
  assert.equal(restoreBuild({ ...f, buildKey: "new" }), "full");
});
