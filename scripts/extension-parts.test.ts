import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_WEIGHT_SECONDS,
  type ExtensionWeightsMode,
  extensionParts,
  extensionWeights,
  resolveExtensionNamespace,
  resolveExtensionWeightsMode,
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
const shared4 = ["shared-1of4", "shared-2of4", "shared-3of4", "shared-4of4"];
const shared5 = [
  "shared-1of5",
  "shared-2of5",
  "shared-3of5",
  "shared-4of5",
  "shared-5of5",
];
const fresh = ["fresh-1of2", "fresh-2of2"];

for (const weightsMode of [
  "local",
  "ci",
] as const satisfies readonly ExtensionWeightsMode[]) {
  for (const config of [
    {
      label: `${weightsMode} default 4 shared shards`,
      names: ["fresh-1of1", ...shared4],
      parts: () => extensionParts({ E2E_EXTENSION_WEIGHTS: weightsMode }),
    },
    {
      label: `${weightsMode} 5 shared shards`,
      names: ["fresh-1of1", ...shared5],
      parts: () =>
        extensionParts({
          E2E_EXTENSION_WEIGHTS: weightsMode,
          E2E_EXTENSION_SHARDS: "5",
        }),
    },
    {
      label: `${weightsMode} 2 fresh shards`,
      names: [...fresh, ...shared4],
      parts: () =>
        extensionParts({
          E2E_EXTENSION_WEIGHTS: weightsMode,
          E2E_EXTENSION_FRESH_SHARDS: "2",
        }),
    },
    {
      label: `${weightsMode} ${[...fresh, ...shared4].join(", ")}`,
      names: [...fresh, ...shared4],
      parts: () =>
        [...fresh, ...shared4].flatMap((name) =>
          extensionParts({
            E2E_EXTENSION_PARTS: name,
            E2E_EXTENSION_WEIGHTS: weightsMode,
          }),
        ),
    },
  ]) {
    test(`exact coverage and at most 10% spread for ${config.label}`, () => {
      const parts = config.parts();
      assert.deepEqual(
        parts.map((part) => part.name),
        config.names,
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
}

test("E2E_EXTENSION_WEIGHTS selects local or ci weights and validates input", () => {
  assert.equal(resolveExtensionWeightsMode({}), "local");
  assert.equal(resolveExtensionWeightsMode({ CI: "" }), "local");
  assert.equal(resolveExtensionWeightsMode({ CI: "0" }), "local");
  assert.equal(resolveExtensionWeightsMode({ CI: "false" }), "local");
  assert.equal(resolveExtensionWeightsMode({ CI: "true" }), "ci");
  assert.equal(resolveExtensionWeightsMode({ CI: "1" }), "ci");
  assert.equal(
    resolveExtensionWeightsMode({ CI: "true", E2E_EXTENSION_WEIGHTS: "local" }),
    "local",
  );
  assert.equal(
    resolveExtensionWeightsMode({ E2E_EXTENSION_WEIGHTS: "ci" }),
    "ci",
  );

  for (const invalid of ["invalid", "prod", "CI", "LOCAL"]) {
    assert.throws(
      () => resolveExtensionWeightsMode({ E2E_EXTENSION_WEIGHTS: invalid }),
      /E2E_EXTENSION_WEIGHTS must be "local" or "ci"/,
    );
    assert.throws(
      () => extensionParts({ E2E_EXTENSION_WEIGHTS: invalid }),
      /E2E_EXTENSION_WEIGHTS must be "local" or "ci"/,
    );
  }

  const localMap = extensionWeights({ E2E_EXTENSION_WEIGHTS: "local" });
  const ciMap = extensionWeights({ E2E_EXTENSION_WEIGHTS: "ci" });
  const readWeights = (name: string) =>
    JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, `../testing/e2e/extension/${name}`),
        "utf8",
      ),
    ) as { seconds: Record<string, number> };
  const localFile = readWeights("weights.local.json");
  const ciFile = readWeights("weights.json");
  assert.deepEqual(localMap, { ...ciFile.seconds, ...localFile.seconds });
  assert.deepEqual(ciMap, ciFile.seconds);

  const mediaViewer =
    "scenarios/extension/signed-in/twitter/chat-from-media-viewer.e2e.ts";
  const expectedLocalWeight = localFile.seconds[mediaViewer];
  assert.ok(
    typeof expectedLocalWeight === "number" && expectedLocalWeight > 0,
    "weights.local.json must contain a positive timing for chat-from-media-viewer",
  );
  const withoutMediaViewer = { ...localMap };
  delete withoutMediaViewer[mediaViewer];
  assert.equal(
    splitFiles([mediaViewer], 1, withoutMediaViewer)[0]?.seconds,
    DEFAULT_WEIGHT_SECONDS,
  );
  assert.equal(
    splitFiles([mediaViewer], 1, localMap)[0]?.seconds,
    expectedLocalWeight,
  );

  assert.deepEqual(
    extensionParts({ CI: "true" }),
    extensionParts({ E2E_EXTENSION_WEIGHTS: "ci" }),
  );
  assert.deepEqual(
    extensionParts({}),
    extensionParts({ E2E_EXTENSION_WEIGHTS: "local" }),
  );
});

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
    E2E_EXTENSION_FRESH_SHARDS: "1",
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
      Object.assign(
        {
          E2E_EXTENSION_PARTS: "fresh-1of2",
          E2E_EXTENSION_FRESH_SHARDS: "2",
        },
        extensionEnv(),
      ),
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
  for (const value of ["0", "-1", "1.5", "bad", String(files.length + 1)]) {
    assert.throws(() => extensionParts({ E2E_EXTENSION_SHARDS: value }));
    assert.throws(() => extensionParts({ E2E_EXTENSION_FRESH_SHARDS: value }));
  }
});
