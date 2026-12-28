import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import {
  defaultMachineLockRoot,
  takeMachineLock,
  takeTestServer,
} from "./dev/machine-lock.mjs";
import { tryFolderLock } from "../testing/e2e/scripts/folder-lock.mjs";
import { namespaces } from "../testing/e2e/scripts/run-full-namespaces.mjs";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "machine-lock-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const directory = join(root, "review");
  const file = join(directory, "owner.json");
  const owner = () => JSON.parse(readFileSync(file, "utf8"));
  return { root, directory, file, owner };
}

const lock = new URL("./dev/machine-lock.mjs", import.meta.url);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`a competing checkout waits for the holder and ${signal} releases it`, async (t) => {
    const { directory, root, owner } = setup(t);
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { takeMachineLock } from "${lock.href}";
      await takeMachineLock(["review"], { label: "mobile tests" });
      process.stdout.write("ready");
      setInterval(() => {}, 1000);
    `,
      ],
      { cwd: root, env: { ...process.env, MEMEX_MACHINE_LOCK_ROOT: root } },
    );
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    await once(child.stdout, "data", { signal: AbortSignal.timeout(15000) });
    const first = owner();
    assert.equal(first.pid, child.pid);
    assert.equal(first.label, "mobile tests");
    assert.ok(Number.isFinite(Date.parse(first.acquiredAt)));
    const messages: string[] = [];
    const exit = once(child, "exit");
    const { release } = await takeMachineLock(["review"], {
      root,
      pollMs: 10,
      log: (message: string) => {
        messages.push(message);
        child.kill(signal);
      },
    });
    assert.equal(owner().pid, process.pid);
    release();
    assert.equal(messages.length, 1);
    for (const field of [first.label, first.cwd, String(child.pid)]) {
      assert.ok(messages[0]!.includes(field));
    }
    assert.equal((await exit)[0], signal === "SIGINT" ? 130 : 143);
    assert.equal(existsSync(directory), false);
  });
}

test("only one waiter recovers a dead PID", async (t) => {
  const { directory, root, file } = setup(t);
  const dead = spawnSync(process.execPath, ["-e", ""]);
  mkdirSync(directory);
  writeFileSync(file, JSON.stringify({ pid: dead.pid }));
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const { release } = await takeMachineLock(["review"], {
        root,
        pollMs: 5,
        log: () => {},
      });
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      release();
    }),
  );
  assert.equal(peak, 1);
  assert.equal(existsSync(directory), false);
});

test("a missing owner has a 30 second grace period", async (t) => {
  const { directory, root, owner } = setup(t);
  mkdirSync(directory);
  let waited = false;
  const { release } = await takeMachineLock(["review"], {
    root,
    pollMs: 5,
    log: () => {
      waited = true;
      const expired = new Date(Date.now() - 31_000);
      utimesSync(directory, expired, expired);
    },
  });
  assert.ok(waited);
  assert.equal(owner().pid, process.pid);
  release();
  assert.equal(existsSync(directory), false);
});

test("POSIX callers with different TMPDIR values share the default lock root", async (t) => {
  const tmpA = mkdtempSync(join(tmpdir(), "machine-lock-tmp-a-"));
  const tmpB = mkdtempSync(join(tmpdir(), "machine-lock-tmp-b-"));
  t.after(() => {
    rmSync(tmpA, { force: true, recursive: true });
    rmSync(tmpB, { force: true, recursive: true });
  });

  assert.equal(
    defaultMachineLockRoot({ TMPDIR: tmpA }, "darwin"),
    "/tmp/memex-machine-locks",
  );
  assert.equal(
    defaultMachineLockRoot(
      { TMPDIR: tmpB, MEMEX_MACHINE_LOCK_ROOT: "  " },
      "linux",
    ),
    "/tmp/memex-machine-locks",
  );
  assert.equal(
    defaultMachineLockRoot({}, "win32"),
    join(tmpdir(), "memex-machine-locks"),
  );
  assert.equal(
    defaultMachineLockRoot({ MEMEX_MACHINE_LOCK_ROOT: ` ${tmpA} ` }, "darwin"),
    resolve(tmpA),
  );

  if (process.platform === "win32") return;

  const lockName = `default-root-${process.pid}-${Date.now()}`;
  const defaultDir = join("/tmp/memex-machine-locks", lockName);
  const releaseFlag = join(tmpA, "release");
  t.after(() => {
    rmSync(defaultDir, { force: true, recursive: true });
    rmSync(`${defaultDir}.claim`, { force: true, recursive: true });
  });

  const holderEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmpA };
  delete holderEnv.MEMEX_MACHINE_LOCK_ROOT;
  const holder = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { existsSync } from "node:fs";
        import { takeMachineLock } from "${lock.href}";
        const { release } = await takeMachineLock([${JSON.stringify(lockName)}], { label: "tmpA holder" });
        process.stdout.write("held");
        while (!existsSync(${JSON.stringify(releaseFlag)})) {
          await new Promise((r) => setTimeout(r, 20));
        }
        release();
      `,
    ],
    { env: holderEnv },
  );
  t.after(() => {
    if (holder.exitCode === null) holder.kill("SIGKILL");
  });
  const holderDone = once(holder, "close");
  await once(holder.stdout, "data", { signal: AbortSignal.timeout(15000) });

  const waiterEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmpB };
  delete waiterEnv.MEMEX_MACHINE_LOCK_ROOT;
  const waiter = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { takeMachineLock } from "${lock.href}";
        const { release } = await takeMachineLock([${JSON.stringify(lockName)}], { pollMs: 10, label: "tmpB waiter" });
        process.stdout.write("acquired");
        release();
      `,
    ],
    { env: waiterEnv },
  );
  t.after(() => {
    if (waiter.exitCode === null) waiter.kill("SIGKILL");
  });
  const waiterDone = once(waiter, "close");
  const [waitMessage] = await once(waiter.stderr, "data", {
    signal: AbortSignal.timeout(15000),
  });
  assert.match(String(waitMessage), /Waiting for tmpA holder/);
  const waiterStdout = once(waiter.stdout, "data", {
    signal: AbortSignal.timeout(15000),
  });
  writeFileSync(releaseFlag, "");
  const [acquired] = await waiterStdout;
  assert.equal(String(acquired), "acquired");
  assert.equal((await holderDone)[0], 0);
  assert.equal((await waiterDone)[0], 0);
  assert.equal(existsSync(defaultDir), false);
});

test("a caller gets the first free one of several locks", async (t) => {
  const { root } = setup(t);
  const names = ["ports-1", "ports-2"];
  const first = await takeMachineLock(names, { root });
  const second = await takeMachineLock(names, { root });
  assert.deepEqual([first.name, second.name], names);
  const third = takeMachineLock(names, {
    root,
    pollMs: 10,
    log: () => second.release(),
  });

  assert.equal((await third).name, "ports-2");
  first.release();
  (await third).release();
});

test("a run that joins while another one claims the lock still goes first", async (t) => {
  const { root } = setup(t);
  const claim = await tryFolderLock(join(root, "review.claim"));
  assert.ok(claim);
  const messages: string[] = [];
  const earlier = join(root, `review.wait.1.${process.pid}.0`);
  const later = takeMachineLock(["review"], {
    root,
    pollMs: 10,
    log: (message) => {
      messages.push(message);
      rmSync(earlier);
    },
  });
  writeFileSync(earlier, "");
  await claim.release();

  (await later).release();
  assert.deepEqual(messages, [
    "[machine-lock:review] Waiting for a run that goes first.",
  ]);
});

test("a waiter that ended or is suspended does not stop the others", async (t) => {
  const { root } = setup(t);
  const dead = spawnSync(process.execPath, ["-e", ""]);
  const ended = join(root, `review.wait.1.${dead.pid}.1`);
  const suspended = join(root, `review.wait.1.${process.pid}.0`);
  writeFileSync(ended, "");
  writeFileSync(suspended, "");
  const minuteAgo = new Date(Date.now() - 60_000);
  utimesSync(suspended, minuteAgo, minuteAgo);

  const { release } = await takeMachineLock(["review"], { root });

  assert.deepEqual(readdirSync(root).toSorted(), [
    "review",
    `review.wait.1.${process.pid}.0`,
  ]);
  release();
});

test("two runs of one test server take turns, and the second reads its ports then", async (t) => {
  const { root } = setup(t);
  // Each run is a process of its own, so it does not know what the other has.
  const takeAsNewRun = (
    ...args: Parameters<typeof takeTestServer>
  ): ReturnType<typeof takeTestServer> => {
    delete process.env.MEMEX_HELD_TEST_SERVERS;
    return takeTestServer(...args);
  };
  t.after(() => delete process.env.MEMEX_HELD_TEST_SERVERS);
  let recorded = [100, 200];
  const other = await takeAsNewRun("/other", () => [100], { root });
  const first = await takeAsNewRun("/server", () => recorded, { root });
  assert.equal(first.portOffset, 200);
  const second = takeAsNewRun("/server", () => recorded, {
    root,
    pollMs: 10,
    log: () => {
      recorded = [200];
      other.release();
      first.release();
    },
  });

  assert.equal((await second).portOffset, 200);
  (await second).release();
});

test("a process that a run starts uses its test server without a wait", async (t) => {
  const { root } = setup(t);
  const run = await takeTestServer("/server", () => [100], { root });
  const { status, stdout } = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { takeTestServer } from "${lock.href}";
        const server = await takeTestServer("/server", () => [200]);
        server.release();
        console.log(server.portOffset);
      `,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, MEMEX_MACHINE_LOCK_ROOT: root },
      timeout: 15_000,
    },
  );

  run.release();

  assert.equal(status, 0);
  assert.equal(stdout.trim(), "100");
});

function takeForFullRun(root: string, portOffset: string, mobile = true) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { takeNamespaces } from "${new URL("../testing/e2e/scripts/run-full-namespaces.mjs", import.meta.url).href}";
        console.log((await takeNamespaces(${mobile}, (name) => "/full/" + name)).length);
      `,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        E2E_EXTENSION_PORT_OFFSET: portOffset,
        MEMEX_MACHINE_LOCK_ROOT: root,
      },
      timeout: 15_000,
    },
  );
}

test("a full run takes all its test servers and gives them back when it ends", (t) => {
  const { root } = setup(t);
  const { status, stdout, stderr } = takeForFullRun(root, "8500");

  assert.equal(status, 0, stderr);
  assert.equal(Number(stdout), Object.keys(namespaces).length);
  assert.equal(stderr, "");
  assert.deepEqual(readdirSync(root), []);
});

test("a full run refuses extension ports that a full run also uses", (t) => {
  const { root } = setup(t);
  const { status, stderr } = takeForFullRun(root, "1100");

  assert.equal(status, 1);
  assert.match(stderr, /uses port offset 1100 for "library"/);

  // The other run can be one with the mobile tests.
  const withoutMobile = takeForFullRun(root, "1200", false);

  assert.equal(withoutMobile.status, 1);
  assert.match(withoutMobile.stderr, /uses port offset 1200 for "mobile"/);
});

test("the watcher of a job pauses only while the job waits for a lock", async (t) => {
  const { root } = setup(t);
  const pauseFile = join(root, "job.paused");
  const before = process.env.DEV_SLOT_PAUSE_FILE;
  process.env.DEV_SLOT_PAUSE_FILE = pauseFile;
  t.after(() => {
    if (before === undefined) delete process.env.DEV_SLOT_PAUSE_FILE;
    else process.env.DEV_SLOT_PAUSE_FILE = before;
  });
  const first = await takeMachineLock(["review"], { root });
  assert.equal(existsSync(pauseFile), false);
  const second = takeMachineLock(["review"], {
    root,
    pollMs: 10,
    log: () => {
      setTimeout(() => {
        assert.equal(existsSync(pauseFile), true);
        first.release();
      }, 50);
    },
  });

  const { release } = await second;
  assert.equal(existsSync(pauseFile), false);
  release();
});
