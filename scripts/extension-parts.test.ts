import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  extensionParts,
  resolveExtensionNamespace,
  splitFiles,
} from "../testing/e2e/extension/namespace.ts";
import { extensionEnv } from "../testing/e2e/scripts/run-full-namespaces.mjs";

const files = readdirSync(
  resolve(import.meta.dirname, "../testing/e2e/scenarios/extension"),
  { recursive: true, encoding: "utf8" },
)
  .filter((file) => file.endsWith(".e2e.ts"))
  .map((file) => `scenarios/extension/${file}`)
  .sort();
const shared = ["shared-1of4", "shared-2of4", "shared-3of4", "shared-4of4"];
const fresh = ["fresh-1of2", "fresh-2of2"];

for (const names of [
  ["fresh-1of1", ...shared],
  [...fresh, ...shared],
]) {
  test(`exact coverage and at most 10% spread for ${names.join(", ")}`, () => {
    const parts =
      names.length === 5
        ? extensionParts({})
        : names.flatMap((name) =>
            extensionParts({ E2E_EXTENSION_PARTS: name }),
          );
    assert.deepEqual(
      parts.map((part) => part.name),
      names,
    );
    assert.deepEqual(parts.flatMap((part) => part.files).sort(), files);
    for (const mode of ["fresh", "shared"]) {
      const times = parts
        .filter((part) => part.mode === mode)
        .map((part) => part.seconds);
      assert.ok(
        Math.max(...times) <= 1.1 * Math.min(...times),
        times.join(", "),
      );
    }
  });
}

test("all possible part counts cover the suite even without timings", () => {
  for (const folder of ["fresh-install", "signed-in"]) {
    const suite = files.filter((file) => file.includes(`/${folder}/`));
    for (let total = 1; total <= suite.length; total++) {
      const parts = splitFiles(suite, total, {});
      assert.ok(parts.every((part) => part.files.length && part.seconds > 0));
      assert.deepEqual(parts.flatMap((part) => part.files).sort(), suite);
    }
    assert.throws(() => splitFiles(suite, suite.length + 1));
  }
});

test("a missing weight and an obsolete one cannot change coverage", () => {
  const suite = files.slice(1);
  assert.deepEqual(
    splitFiles(suite, 2, { [files[0]]: splitFiles([files[0]], 1)[0].seconds })
      .flatMap((part) => part.files)
      .sort(),
    suite,
  );
});

test("explicit parts override the local count and isolate fresh profiles", () => {
  const parts = extensionParts({
    E2E_EXTENSION_PARTS: fresh.join(", "),
    E2E_EXTENSION_SHARDS: "1",
  });
  assert.deepEqual(
    parts.map((part) => part.name),
    fresh,
  );
  const profiles = parts.map(({ mode, index, total }) =>
    resolveExtensionNamespace({
      E2E_EXTENSION_PROFILE: mode,
      E2E_EXTENSION_SHARD: `${index}/${total}`,
    }),
  );
  assert.deepEqual(
    profiles.map((profile) => profile.profileName),
    fresh,
  );
  assert.notEqual(profiles[0].profileDir, profiles[1].profileDir);
  assert.deepEqual(
    extensionParts({ E2E_EXTENSION_SHARDS: "1" }).map((part) => part.name),
    ["fresh-1of1", "shared-1of1"],
  );
});

test("a full run takes every part, also when the shell names one", () => {
  assert.deepEqual(
    extensionParts(
      Object.assign({ E2E_EXTENSION_PARTS: "fresh-1of2" }, extensionEnv()),
    ),
    extensionParts({}),
  );
});

test("reject empty, malformed, overlapping and impossible parts", () => {
  for (const value of [
    "",
    "fresh",
    "shared-0of2",
    "fresh-3of2",
    "fresh-1of2,",
    "other-1of1",
    "shared-1of2,shared-1of2",
    "fresh-1of1,fresh-2of2",
    `fresh-1of${files.length + 1}`,
  ]) {
    assert.throws(() => extensionParts({ E2E_EXTENSION_PARTS: value }), value);
  }
  for (const value of ["0", "1.5", "bad"])
    assert.throws(() => extensionParts({ E2E_EXTENSION_SHARDS: value }));
});
