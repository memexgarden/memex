import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withFolderLock } from "../../testing/e2e/scripts/folder-lock.mjs";
import { joinLine } from "./machine-lock-line.mjs";

function holder(directory) {
  let owner;
  try {
    owner = JSON.parse(readFileSync(join(directory, "owner.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  if (Number.isSafeInteger(owner?.pid) && owner.pid > 0) {
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return null;
      if (error.code !== "EPERM") throw error;
    }
    return `${owner.label} (PID ${owner.pid}, ${owner.cwd}, since ${owner.acquiredAt})`;
  }
  const stat = statSync(directory, { throwIfNoEntry: false });
  return stat && Date.now() - stat.mtimeMs <= 30_000
    ? "a process writing owner.json"
    : null;
}

// Serialize the stale check and replacement. Otherwise a second waiter can
// delete the first waiter's new lock after both read the same dead PID.
function claim(directory, label) {
  const current = holder(directory);
  if (current) return current;
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory);
  try {
    writeFileSync(
      join(directory, "owner.json"),
      JSON.stringify({
        pid: process.pid,
        cwd: process.cwd(),
        label,
        acquiredAt: new Date().toISOString(),
      }),
    );
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return null;
}

function stop(signal) {
  // A process with a listener of its own cleans up first and then exits.
  if (process.listenerCount(signal) === 1) {
    process.exit(signal === "SIGINT" ? 130 : 143);
  }
}

// All locks share one exit listener, because Node warns about more than ten.
const held = new Set();

function releaseAll() {
  for (const release of held) release();
}

function protect(directory) {
  if (!held.size) {
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    process.on("exit", releaseAll);
  }
  function release() {
    held.delete(release);
    if (!held.size) {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      process.off("exit", releaseAll);
    }
    // Never leave an empty lock at the shared path during deletion.
    const retired = `${directory}.released-${process.pid}`;
    renameSync(directory, retired);
    rmSync(retired, { recursive: true, force: true });
  }
  held.add(release);
  return release;
}

export function defaultMachineLockRoot(
  env = process.env,
  platform = process.platform,
) {
  const configured = env.MEMEX_MACHINE_LOCK_ROOT?.trim();
  if (configured) return resolve(configured);
  // Use `/tmp/memex-machine-locks` on POSIX because macOS gives GUI apps and
  // login shells different `$TMPDIR` paths under `/var/folders`.
  return platform === "win32"
    ? join(tmpdir(), "memex-machine-locks")
    : "/tmp/memex-machine-locks";
}

/**
 * Takes the first free lock of `names`, and waits while each one has a holder
 * or another process is before this one in its line.
 * `release` gives it back, and so does the end of this process.
 */
export async function takeMachineLock(
  names,
  {
    root = defaultMachineLockRoot(),
    label = names[0],
    pollMs = 500,
    log = (message) => {
      process.stderr.write(message + "\n");
    },
  } = {},
) {
  if (!names.every((name) => /^[\w-]+$/.test(name))) {
    throw new Error("Invalid machine lock name");
  }
  // The watcher of this job must not take the wait for a stall.
  const pauseFile = process.env.DEV_SLOT_PAUSE_FILE;
  const line = joinLine(root, names);
  let previous;
  try {
    for (;;) {
      let current;
      for (const name of names) {
        const directory = resolve(root, name);
        const owner = await withFolderLock(`${directory}.claim`, () =>
          line.isFirst(name)
            ? claim(directory, label)
            : (holder(directory) ?? "a run that goes first"),
        );
        if (!owner) {
          if (pauseFile) rmSync(pauseFile, { force: true });
          return { name, release: protect(directory) };
        }
        current ??= owner;
      }
      if (current !== previous) {
        log(`[machine-lock:${names[0]}] Waiting for ${current}.`);
        previous = current;
        if (pauseFile) writeFileSync(pauseFile, "");
      }
      await sleep(pollMs);
    }
  } finally {
    line.leave();
  }
}

const heldTestServers = () =>
  JSON.parse(process.env.MEMEX_HELD_TEST_SERVERS || "{}");

/**
 * Takes the folder of a test server, and then the first free port offset of
 * those that `readOffsets` gives. It waits while another run has them. The
 * folder comes first, because it records the offset of an existing server. A
 * process that this one starts uses the same server and does not wait for it.
 */
export async function takeTestServer(folder, readOffsets, options) {
  const held = heldTestServers();
  if (folder in held) return { portOffset: held[folder], release() {} };
  const folderHash = createHash("sha256").update(folder).digest("hex");
  const server = await takeMachineLock(
    [`test-server-${folderHash.slice(0, 16)}`],
    options,
  );
  const offsets = readOffsets();
  const names = offsets.map((offset) => `test-ports-${offset}`);
  const ports = await takeMachineLock(names, options);
  const portOffset = offsets[names.indexOf(ports.name)];
  process.env.MEMEX_HELD_TEST_SERVERS = JSON.stringify({
    ...heldTestServers(),
    [folder]: portOffset,
  });
  return {
    portOffset,
    release() {
      const { [folder]: _released, ...others } = heldTestServers();
      process.env.MEMEX_HELD_TEST_SERVERS = JSON.stringify(others);
      ports.release();
      server.release();
    },
  };
}
