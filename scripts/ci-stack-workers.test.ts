import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { extensionSocialReplaySettings } from "../testing/e2e/fake-openrouter/key.ts";
import {
  seedNamespace,
  seedPresetNames,
} from "../testing/e2e/scripts/seed-namespace.mjs";
import { namespaceStartupFlags, startWorkers } from "./ci/stack.mjs";

async function workersThatAnswer(t: TestContext, statuses: number[]) {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? "");
    const status = statuses[Math.min(paths.length, statuses.length) - 1]!;
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, paths };
}

test("waits until each background worker is ready", async (t) => {
  const { origin, paths } = await workersThatAnswer(t, [503, 503, 200]);

  await startWorkers(origin);

  assert.deepEqual(paths, ["/ping", "/ping", "/ping"]);
});

test("fails when the background workers cannot start", async (t) => {
  const { origin, paths } = await workersThatAnswer(t, [500]);

  await assert.rejects(startWorkers(origin), /answered 500 to \/ping/);

  assert.equal(paths.length, 1);
});

const providerKeys = extensionSocialReplaySettings.join("\n");
const skipAll = ["--no-seed", "--no-demo-search", "--no-optional"];

test("startup defaults still follow the presence of provider settings", () => {
  assert.deepEqual(namespaceStartupFlags(), skipAll);
  assert.deepEqual(namespaceStartupFlags({ providerKeys }), []);
  assert.deepEqual(namespaceStartupFlags({ providerKeys: "" }), []);
});

test("replay settings can skip all startup extras or select them independently", () => {
  assert.deepEqual(
    namespaceStartupFlags({
      providerKeys,
      seed: false,
      demoSearch: false,
      optional: false,
    }),
    skipAll,
  );
  assert.deepEqual(namespaceStartupFlags({ providerKeys, seed: [] }), [
    "--no-seed",
  ]);
  assert.deepEqual(namespaceStartupFlags({ seed: true, optional: true }), [
    "--seed",
    "--no-demo-search",
  ]);
  assert.deepEqual(namespaceStartupFlags({ demoSearch: true }), [
    "--no-seed",
    "--no-optional",
  ]);
});

test("selects named catalog entries once, retaining the full catalog by default", () => {
  const { presets } = JSON.parse(
    readFileSync(
      new URL("../testing/e2e/seed-catalog.json", import.meta.url),
      "utf8",
    ),
  );
  const names = Object.keys(presets);
  assert.deepEqual(seedPresetNames(), names);
  const selected = names.slice(0, 2);
  assert.deepEqual(seedPresetNames([...selected, ...selected]), selected);
  assert.deepEqual(
    namespaceStartupFlags({ providerKeys, seed: selected }),
    selected.flatMap((name) => ["--preset", name]),
  );
});

test("a reseed refuses single presets, which would drop the other accounts", async () => {
  await assert.rejects(
    seedNamespace("unused", { reseed: true, presets: ["library"] }),
    /--reseed replaces every account/,
  );
});

test("up and seed reject --reseed with --preset before provisioning", () => {
  for (const command of ["up", "seed"]) {
    const result = spawnSync(
      process.execPath,
      [
        "testing/e2e/scripts/backend-namespace.mjs",
        command,
        "reseed-conflict",
        "--reseed",
        "--preset",
        "empty",
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--reseed conflicts with --preset/);
  }
});

test("up rejects an unknown preset even after a valid one and before provisioning", () => {
  for (const invalid of ["constructor", "unknown"]) {
    const result = spawnSync(
      process.execPath,
      [
        "testing/e2e/scripts/backend-namespace.mjs",
        "up",
        "invalid-preset",
        ...namespaceStartupFlags({ seed: ["empty", invalid] }),
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unknown seed preset/);
  }
});
