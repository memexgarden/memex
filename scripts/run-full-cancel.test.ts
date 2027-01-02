import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { takeMachineLock } from "./dev/machine-lock.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));

test("cancelling a full run that waits leaves the backends of the other run alone", async (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "full-run-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  for (const entry of [
    "testing/e2e",
    "scripts/dev",
    "scripts/dev-slot-load.ts",
    "scripts/dev-slot-watch.ts",
    "server/launcher",
  ]) {
    cpSync(path.join(repository, entry), path.join(root, entry), {
      recursive: true,
    });
  }
  symlinkSync(
    path.join(repository, "node_modules"),
    path.join(root, "node_modules"),
  );
  write("package.json", '{ "type": "module" }');
  // These need the internet and the whole mobile app.
  write(
    "testing/e2e/scripts/upload-files.mjs",
    "export async function prepareUploadFiles() {}\n",
  );
  write(
    "scripts/deploy/release/mobile-closure.mjs",
    'export const mobileRoot = "mobile";\nexport const shellClosure = () => [];\n',
  );
  write(
    "testing/e2e/scripts/backend-namespace.mjs",
    'import { appendFileSync } from "node:fs";\nappendFileSync("backend-commands", process.argv.slice(2).join(" ") + "\\n");\n',
  );
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  // The other run has this backend and its ports.
  write(".cache/e2e/library/namespace.json", '{ "portOffset": 1100 }');
  const lockRoot = path.join(root, "locks");
  const { release } = await takeMachineLock(["test-ports-1100"], {
    root: lockRoot,
  });

  // The queue would see the job of these tests as paused after the cancel.
  const {
    DEV_SLOT_PAUSE_FILE,
    MEMEX_HELD_TEST_SERVERS,
    E2E_EXTENSION_PORT_OFFSET,
    ...env
  } = process.env;
  const run = spawn(
    process.execPath,
    ["testing/e2e/scripts/run-full.mjs", "--no-mobile"],
    { cwd: root, env: { ...env, MEMEX_MACHINE_LOCK_ROOT: lockRoot } },
  );
  let output = "";
  run.stdout.on("data", (chunk) => (output += chunk));
  run.stderr.on("data", (chunk) => {
    output += chunk;
    if (output.includes("Waiting for test-ports-1100")) run.kill("SIGINT");
  });
  const [status] = await once(run, "close");
  release();

  assert.match(output, /Waiting for test-ports-1100/);
  assert.equal(status, 130, output);
  assert.equal(existsSync(path.join(root, "backend-commands")), false);
});
