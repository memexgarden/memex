import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  beginRun,
  keepStackAfterRuns,
  lastingFlags,
  restartFlags,
} from "../testing/e2e/scripts/namespace-run.mjs";

/** A stack that refuses a second start, like the launcher. */
function testStack(t: TestContext, { isRunning }: { isRunning: boolean }) {
  const home = mkdtempSync(join(tmpdir(), "namespace-run-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const infoFile = join(home, "namespace.json");
  const setCode = (runtime: string) =>
    writeFileSync(infoFile, JSON.stringify({ parts: { runtime } }));
  setCode("old");
  const stack = {
    isRunning,
    source: "old",
    breaks: false,
    code: () => JSON.parse(readFileSync(infoFile, "utf8")).parts.runtime,
  };
  const begin = (pid = process.pid) =>
    beginRun({
      home,
      pid,
      isRunning: async () => stack.isRunning,
      build: async () => ({ runtime: stack.source }),
      start: async () => {
        assert.equal(stack.isRunning, false, "The stack already runs.");
        await delay(50);
        assert.equal(stack.isRunning, false, "The stack already runs.");
        stack.isRunning = true;
        if (stack.breaks) throw new Error("no port");
        setCode(stack.source);
      },
      refresh: async () => setCode(stack.source),
      stop: async () => {
        stack.isRunning = false;
      },
    });
  return { home, stack, begin };
}

test("a run starts a stopped stack with the current code and stops it", async (t) => {
  const { stack, begin } = testStack(t, { isRunning: false });
  stack.source = "new";
  const end = await begin();
  assert.equal(stack.isRunning, true);
  assert.equal(stack.code(), "new");
  await end();
  assert.equal(stack.isRunning, false);
});

test("a run gives a running stack the current code and leaves it on", async (t) => {
  const { stack, begin } = testStack(t, { isRunning: true });
  stack.source = "new";
  const end = await begin();
  assert.equal(stack.code(), "new");
  await end();
  assert.equal(stack.isRunning, true);
});

test("the last of several runs stops the stack", async (t) => {
  const { stack, begin } = testStack(t, { isRunning: false });
  // The second waits for the first, and then finds the new code.
  stack.source = "new";
  // The parent process is alive, like a second run.
  const [endFirst, endSecond] = await Promise.all([
    begin(),
    begin(process.ppid),
  ]);
  assert.equal(stack.code(), "new");
  await endFirst();
  assert.equal(stack.isRunning, true);

  // New code may not reach the tests that still run.
  stack.source = "newer";
  await assert.rejects(begin(), /Another run tests older code/);
  assert.equal(stack.isRunning, true);
  assert.equal(stack.code(), "new");

  await endSecond();
  assert.equal(stack.isRunning, false);
});

test("a stack that a person starts during a run stays on", async (t) => {
  const { home, stack, begin } = testStack(t, { isRunning: false });
  const end = await begin();
  await keepStackAfterRuns(home);
  await end();
  assert.equal(stack.isRunning, true);
});

test("a run starts a namespace again with its own options", () => {
  const cacheDir = "/tmp/programs";
  const runtime = "runtime-1";
  assert.deepEqual(
    restartFlags({
      cacheDir,
      parts: { runtime },
      startFlags: lastingFlags({ "no-optional": true, reseed: true }),
    }),
    {
      "cache-dir": cacheDir,
      "no-demo-search": false,
      "no-optional": true,
      "no-seed": true,
      "no-web": true,
    },
  );
  assert.deepEqual(
    restartFlags({
      cacheDir,
      parts: { runtime, web: "web-1" },
      startFlags: lastingFlags({ "no-demo-search": true }),
    }),
    {
      "cache-dir": cacheDir,
      "no-demo-search": true,
      "no-optional": false,
      "no-seed": true,
      "no-web": false,
    },
  );
});

test("a failed start leaves no services and no trace of the run", async (t) => {
  const { home, stack, begin } = testStack(t, { isRunning: false });
  stack.breaks = true;
  await assert.rejects(begin(), /no port/);
  assert.equal(stack.isRunning, false);
  assert.deepEqual(readdirSync(home).sort(), ["namespace.json", "runs"]);
  assert.deepEqual(readdirSync(join(home, "runs")), []);
});
