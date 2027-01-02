import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { Effect, Exit } from "effect";
import { installSelfHostedNodeDependencies } from "../server/launcher/installer.mjs";
import { run } from "../server/launcher/prepare-local.mjs";

const root = resolve(import.meta.dirname, "..");
const installPath = join(root, "client/touchpoints/self-hosting/install.sh");
const installerModuleUrl = pathToFileURL(
  join(root, "server/launcher/installer.mjs"),
).href;

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "memex-installer-output-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("install.sh run_step hides noisy output on success and prints full output on failure", (t) => {
  const dir = scratch(t);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const name of ["sh", "dirname", "mktemp", "rm", "cat", "env"]) {
    const source = execFileSync("sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
    }).trim();
    symlinkSync(source, join(bin, name));
  }
  const tool = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, {
      mode: 0o755,
    });
  tool("uname", 'case "${1:-}" in -s) echo Linux ;; -m) echo x86_64 ;; esac');
  tool("id", "echo 0");
  tool(
    "apt-get",
    `if [ "\${1:-}" = "update" ]; then
      echo "noisy apt update stdout"
      echo "noisy apt update stderr" >&2
      exit 0
    fi
    echo "first apt install stdout"
    echo "failing apt install stderr" >&2
    exit 42`,
  );
  const meminfo = join(dir, "meminfo");
  writeFileSync(meminfo, "MemTotal: 2097152 kB\nSwapTotal: 0 kB\n");

  const result = spawnSync("sh", [installPath], {
    cwd: dir,
    env: {
      PATH: bin,
      TMPDIR: dir,
      MEMEX_MEMINFO_FILE: meminfo,
      MEMEX_TTY_DEVICE: "/dev/null",
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 42);
  assert.doesNotMatch(result.stdout + result.stderr, /noisy apt update/);
  assert.match(result.stderr, /first apt install stdout/);
  assert.match(result.stderr, /failing apt install stderr/);
});

test("install.sh gives the env file to the launcher only after it exists", (t) => {
  const dir = scratch(t);
  const bin = join(dir, "bin");
  const release = join(dir, "release");
  const launcherDir = join(release, "server/launcher");
  const setupDir = join(release, "client/touchpoints/self-hosting/setup");
  mkdirSync(bin);
  mkdirSync(launcherDir, { recursive: true });
  mkdirSync(setupDir, { recursive: true });
  writeFileSync(
    join(bin, "uname"),
    '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac\n',
    { mode: 0o755 },
  );
  const calls = join(dir, "calls.log");
  const envFile = join(dir, "etc/memex.env");
  // The real node runs these files, because node itself reads --env-file.
  writeFileSync(
    join(launcherDir, "cli.mjs"),
    `import { appendFileSync, readFileSync } from "node:fs";
const index = process.argv.indexOf("--env-file");
const settings = index < 0 ? "no settings" : readFileSync(process.argv[index + 1], "utf8").trim();
appendFileSync(${JSON.stringify(calls)}, process.argv[2] + " " + settings + "\\n");
`,
  );
  writeFileSync(
    join(setupDir, "configure.mjs"),
    `import { writeFileSync } from "node:fs";
writeFileSync(process.argv[process.argv.indexOf("--env-path") + 1], "A=1\\n");
`,
  );
  const result = spawnSync(
    "sh",
    [
      installPath,
      "--install-dir",
      release,
      "--home",
      join(dir, "home"),
      "--env-file",
      envFile,
      "--no-start",
    ],
    {
      cwd: dir,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        TMPDIR: dir,
        MEMEX_NODE_BIN: process.execPath,
      },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
    "install no settings",
    "prepare A=1",
  ]);
});

test("prepare-local run reports signal kills, SIGKILL OOM hint, and full failure output", async () => {
  await assert.rejects(
    Effect.runPromise(
      run(process.execPath, [
        "-e",
        'process.stdout.write("before-kill\\n"); process.kill(process.pid, "SIGKILL");',
      ]),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /exited with null/);
      assert.match(error.message, /SIGKILL/);
      assert.match(error.message, /out of memory/i);
      assert.match(error.message, /before-kill/);
      return true;
    },
  );

  await assert.rejects(
    Effect.runPromise(
      run(process.execPath, ["-e", 'process.kill(process.pid, "SIGTERM");']),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /exited with null/);
      assert.match(error.message, /SIGTERM/);
      assert.doesNotMatch(error.message, /out of memory/i);
      return true;
    },
  );

  await assert.rejects(
    Effect.runPromise(
      run(process.execPath, [
        "-e",
        'process.stdout.write(["BEGIN","OUTPUT"].join("_") + "x".repeat(3000) + ["FINISH","OUTPUT"].join("_")); process.exit(2);',
      ]),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /BEGIN_OUTPUT/);
      assert.match(error.message, /FINISH_OUTPUT/);
      return true;
    },
  );
});

test("prepare-local run can be interrupted before a missing program reports its error", async () => {
  const abort = new AbortController();
  const exit = Effect.runPromiseExit(run("/nonexistent/memex-program", []), {
    signal: abort.signal,
  });
  abort.abort();
  assert.ok(Exit.isFailure(await exit));
  // An error without a listener would end this process on the next tick.
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("installSelfHostedNodeDependencies captures pnpm output and reports SIGKILL clearly", async (t) => {
  const dir = scratch(t);
  const pkgDir = join(
    dir,
    "client/touchpoints/self-hosting/runtime-dependencies",
  );
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), '{"name":"test-runtime"}\n');
  writeFileSync(join(pkgDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

  const fakeNodeDir = join(dir, "node-bin");
  mkdirSync(fakeNodeDir);
  const fakeNodeBin = join(fakeNodeDir, "node");
  writeFileSync(fakeNodeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const fakePnpm = join(fakeNodeDir, "pnpm");

  writeFileSync(
    fakePnpm,
    `#!/bin/sh
printf 'Progress: resolved 100\\r\\n+++++\\n'
echo 'pnpm stderr noise' >&2
mkdir -p node_modules
exit 0
`,
    { mode: 0o755 },
  );
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { Effect, Exit } from "effect";
       import { installSelfHostedNodeDependencies } from ${JSON.stringify(installerModuleUrl)};
       await Effect.runPromise(installSelfHostedNodeDependencies({
         repoRoot: ${JSON.stringify(dir)},
         nodeBin: ${JSON.stringify(fakeNodeBin)},
         force: true,
       }));`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /Installing frozen production/);
  assert.match(child.stdout, /Installed production Node/);
  assert.doesNotMatch(
    child.stdout + child.stderr,
    /Progress:|\+\+\+|stderr noise/,
  );

  writeFileSync(
    fakePnpm,
    `#!/bin/sh
echo "pnpm stdout line before kill"
echo "pnpm stderr line before kill" >&2
kill -KILL $$
`,
    { mode: 0o755 },
  );
  await assert.rejects(
    Effect.runPromise(
      installSelfHostedNodeDependencies({
        repoRoot: dir,
        nodeBin: fakeNodeBin,
        force: true,
        log: () => {},
      }),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /exited with null/);
      assert.match(error.message, /SIGKILL/);
      assert.match(error.message, /out of memory/i);
      assert.match(error.message, /pnpm stdout line before kill/);
      assert.match(error.message, /pnpm stderr line before kill/);
      return true;
    },
  );
});
