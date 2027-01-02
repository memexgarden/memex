import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BIN_MEMEX,
  REPO_ROOT,
  createFakeSystemdBin,
} from "./self-hosted-cli-fixture.ts";

test("diagnostics help shows usage without writing a support bundle", (t) => {
  const { root, env } = createFakeSystemdBin(t, []);
  for (const flag of ["--help", "-h"]) {
    const output = execFileSync("sh", [BIN_MEMEX, "diagnostics", flag], {
      cwd: root,
      env,
      encoding: "utf8",
    });
    assert.equal(existsSync(path.join(root, flag)), false);
    assert.match(output, /Usage: memex diagnostics/);
  }
});

test("systemd status reports running, asleep, scheduled, failed, and stopped units without fake log paths", (t) => {
  const { root, runMemex } = createFakeSystemdBin(t, [
    { id: "memex.target", active: "active", sub: "active" },
    { id: "memex-prepare.service", active: "active", sub: "exited", pid: 0 },
    {
      id: "memex-postgres.service",
      active: "active",
      sub: "running",
      pid: 4100,
    },
    { id: "memex-core.service", active: "active", sub: "running", pid: 4210 },
    {
      id: "memex-gateway.service",
      active: "active",
      sub: "running",
      pid: 4211,
    },
    {
      id: "memex-qdrant.service",
      active: "inactive",
      sub: "dead",
      pid: 0,
      unitFileState: "static",
    },
    { id: "memex-qdrant.socket", active: "active", sub: "listening", pid: 0 },
    {
      id: "memex-qdrant-proxy.service",
      active: "inactive",
      sub: "dead",
      pid: 0,
      unitFileState: "static",
    },
    {
      id: "memex-workers.service",
      active: "inactive",
      sub: "dead",
      pid: 0,
      unitFileState: "static",
    },
    { id: "memex-workers.socket", active: "active", sub: "listening", pid: 0 },
    {
      id: "memex-realtime.service",
      active: "failed",
      sub: "failed",
      pid: 0,
      unitFileState: "static",
    },
    { id: "memex-realtime.socket", active: "active", sub: "listening", pid: 0 },
    { id: "memex-rest.service", active: "inactive", sub: "dead", pid: 0 },
    {
      id: "memex-pgbackrest.service",
      active: "inactive",
      sub: "dead",
      pid: 0,
      unitFileState: "static",
    },
    { id: "memex-pgbackrest.timer", active: "active", sub: "waiting", pid: 0 },
  ]);

  const output = runMemex("status");
  assert.match(output, /memex\.target\s+\(active\)/);
  assert.match(output, /^core\s+running\s+4210\b/m);
  assert.match(output, /^gateway\s+running\s+4211\b/m);
  assert.match(output, /^postgres\s+running\s+4100\b/m);
  assert.match(
    output,
    /^qdrant\s+asleep\s+-\s+.*memex-qdrant\.socket.*listening/m,
  );
  assert.match(
    output,
    /^workers\s+asleep\s+-\s+.*memex-workers\.socket.*listening/m,
  );
  assert.match(output, /^realtime\s+failed\b/m);
  assert.match(output, /^rest\s+stopped\b/m);
  assert.match(output, /^pgbackrest\s+scheduled\b/m);
  assert.match(output, /memex logs <service>/);
  assert.doesNotMatch(output, /\/state\/logs\/.*\.log/);

  const bundle = path.join(root, "support.tar.gz");
  runMemex("diagnostics", bundle);
  const extracted = path.join(root, "extracted");
  mkdirSync(extracted);
  execFileSync("tar", ["-xzf", bundle, "-C", extracted]);
  const servicesTxt = readFileSync(
    path.join(extracted, "services.txt"),
    "utf8",
  );
  assert.equal(servicesTxt, output);
});

test("status fails when systemd does not answer", (t) => {
  const { env, writeTool } = createFakeSystemdBin(t, []);
  writeTool(
    "systemctl",
    'case "$1" in show) echo "Failed to connect to bus" >&2; exit 1 ;; esac',
  );
  const result = spawnSync("sh", [BIN_MEMEX, "status"], {
    env,
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});

test("setup reads the address and the token from the same installation", (t) => {
  const { env, envFile } = createFakeSystemdBin(t, []);
  writeFileSync(
    envFile,
    "MEMEX_PUBLIC_ORIGIN=https://this.example\nMEMEX_SETUP_TOKEN=fake-token\n",
  );
  const link = execFileSync("sh", [BIN_MEMEX, "setup"], {
    env: { ...env, MEMEX_PUBLIC_ORIGIN: "https://other.example" },
    encoding: "utf8",
  });
  assert.equal(
    link.trim(),
    "https://this.example/api/setup/start?token=fake-token",
  );
});

test("non-systemd status keeps launcher output", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-cli-nosystemd-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = path.join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const fakeUname = path.join(binDir, "uname");
  writeFileSync(fakeUname, '#!/bin/sh\nprintf "Darwin\\n"\n');
  chmodSync(fakeUname, 0o755);

  const envFile = path.join(root, "memex.env");
  writeFileSync(envFile, "");

  const output = execFileSync("sh", [BIN_MEMEX, "status"], {
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      MEMEX_NODE_BIN: process.execPath,
      MEMEX_INSTALL_DIR: REPO_ROOT,
      MEMEX_HOME: root,
      MEMEX_ENV_FILE: envFile,
    },
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(output, /^SERVICE\s+STATE\s+HEALTH\s+PID\s+PORT\s+LOG$/m);
  assert.match(output, /^core\s+stopped\b/m);
});

test(
  "status and ready work without env access while privileged commands ask for sudo in one line",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const server = createServer((req, res) => {
      if (req.url === "/readyz") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ready: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const serverPort = String((server.address() as AddressInfo).port);

    for (const mode of ["unreadable-file", "unreadable-dir"] as const) {
      const { root, binDir, envFile, homeDir, env } = createFakeSystemdBin(t, [
        { id: "memex.target", active: "active", sub: "active" },
        { id: "memex-core.service", active: "active", sub: "running", pid: 77 },
      ]);
      const etcDir = path.join(root, "etc-memex");
      const lockedEnv = path.join(etcDir, "memex.env");
      mkdirSync(etcDir, { recursive: true });
      writeFileSync(lockedEnv, "MEMEX_PUBLIC_ORIGIN=https://memex.example\n");
      chmodSync(lockedEnv, 0o000);
      if (mode === "unreadable-dir") {
        chmodSync(etcDir, 0o000);
        chmodSync(homeDir, 0o000);
      }
      try {
        const lockedEnvVars = {
          ...env,
          MEMEX_ENV_FILE: lockedEnv,
          MEMEX_SERVER_PORT: serverPort,
        };

        const statusOut = execFileSync("sh", [BIN_MEMEX, "status"], {
          env: lockedEnvVars,
          encoding: "utf8",
          stdio: "pipe",
        });
        assert.match(statusOut, /^core\s+running\s+77\b/m);

        const { stdout: readyOut } = await execFileAsync(
          "sh",
          [BIN_MEMEX, "ready"],
          {
            env: lockedEnvVars,
            encoding: "utf8",
          },
        );
        assert.deepEqual(JSON.parse(readyOut), { ready: true });

        const bundlePath = path.join(root, `bundle-${mode}.tar.gz`);
        for (const args of [
          ["backup"],
          ["diagnostics", bundlePath],
          ["diagnostics", path.join(root, "Support Bundle.tar.gz")],
          ["setup"],
          ["restore", "2026-01-01_00-00-00-000Z"],
          ["set-domain", "memex.example.com"],
          ...(mode === "unreadable-dir" ? [["backups"]] : []),
        ]) {
          const result = spawnSync("sh", [BIN_MEMEX, ...args], {
            env: lockedEnvVars,
            encoding: "utf8",
          });
          assert.notEqual(
            result.status,
            0,
            `${mode}: memex ${args.join(" ")} must exit non-zero`,
          );
          const lines = result.stderr.trim().split("\n").filter(Boolean);
          assert.equal(
            lines.length,
            1,
            `${mode}: memex ${args.join(" ")} stderr must be one line, got:\n${result.stderr}`,
          );
          assert.ok(
            lines[0]!.endsWith(
              `sudo ${[BIN_MEMEX, ...args]
                .map((value) => (value.includes(" ") ? `'${value}'` : value))
                .join(" ")}`,
            ),
            `the retry command must keep the arguments, got: ${lines[0]}`,
          );
          assert.doesNotMatch(result.stderr, /\bat\s+/);
          assert.doesNotMatch(
            result.stderr,
            /MEMEX_PUBLIC_ORIGIN is not configured/,
          );
        }

        // Non-systemd status also needs sudo when the env file cannot be read.
        const darwinBin = path.join(root, "darwin-bin");
        mkdirSync(darwinBin, { recursive: true });
        writeFileSync(
          path.join(darwinBin, "uname"),
          '#!/bin/sh\nprintf "Darwin\\n"\n',
        );
        chmodSync(path.join(darwinBin, "uname"), 0o755);
        const nonSystemdStatus = spawnSync("sh", [BIN_MEMEX, "status"], {
          env: {
            ...lockedEnvVars,
            PATH: `${darwinBin}:${process.env.PATH}`,
          },
          encoding: "utf8",
        });
        assert.notEqual(nonSystemdStatus.status, 0);
        assert.equal(
          nonSystemdStatus.stderr.trim().split("\n").filter(Boolean).length,
          1,
        );
        assert.match(nonSystemdStatus.stderr, /sudo/i);

        if (mode === "unreadable-file") {
          assert.equal(statSync(lockedEnv).mode & 0o777, 0o000);
        } else {
          assert.equal(statSync(etcDir).mode & 0o777, 0o000);
        }
        assert.ok(binDir && envFile);
      } finally {
        chmodSync(etcDir, 0o700);
        chmodSync(lockedEnv, 0o600);
        chmodSync(homeDir, 0o700);
      }
    }
  },
);

test("applying a systemd performance request activates memex.target and memex-pgbackrest.timer", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-perf-target-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = path.join(root, "bin");
  const installDir = path.join(root, "install");
  const launcherDir = path.join(installDir, "server/launcher");
  const homeDir = path.join(root, "home");
  const envFile = path.join(root, "memex.env");
  const callsLog = path.join(root, "calls.log");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(launcherDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  symlinkSync(
    path.resolve("node_modules"),
    path.join(installDir, "node_modules"),
    "dir",
  );
  writeFileSync(envFile, "MEMEX_IDLE_SLEEP_MINUTES=0\n", { mode: 0o600 });

  // Reuse real performance modules while stubbing cli.mjs so no system units are touched.
  const realLauncher = path.resolve("server/launcher");
  for (const name of [
    "performance.mjs",
    "performance-profiles.json",
    "performance-values.mjs",
    "postgres-performance.mjs",
    "socket-sleep.mjs",
    "io.mjs",
  ]) {
    writeFileSync(
      path.join(launcherDir, name),
      readFileSync(path.join(realLauncher, name)),
    );
  }
  writeFileSync(
    path.join(launcherDir, "cli.mjs"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(callsLog)}, "launcher " + process.argv.slice(2, 4).join(" ") + "\\n");
`,
  );

  const fakeSystemctl = path.join(binDir, "systemctl");
  writeFileSync(
    fakeSystemctl,
    `#!/bin/sh\nprintf 'systemctl %s\\n' "$*" >> ${JSON.stringify(callsLog)}\n`,
  );
  chmodSync(fakeSystemctl, 0o755);

  const runnerUrl = path.resolve(
    "client/touchpoints/self-hosting/ops/runner.mjs",
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { applyPerformanceRequest } from ${JSON.stringify(runnerUrl)};
       await applyPerformanceRequest(
         {
           operation: "performance",
           values: { "sleep.idleMinutes": 10, "rest.dbPool": 2 },
           restartServices: ["qdrant", "rest", "core", "workers"],
         },
         {
           installDir: ${JSON.stringify(installDir)},
           stateRoot: ${JSON.stringify(homeDir)},
           envPath: ${JSON.stringify(envFile)},
           managedDeployment: false,
           useSystemd: true,
           skipReadinessCheck: true,
         },
       );`,
    ],
    {
      env: {
        ...process.env,
        MEMEX_INSTALL_DIR: installDir,
        PATH: `${binDir}:${process.env.PATH}`,
      },
      encoding: "utf8",
      stdio: "pipe",
    },
  );

  const calls = readFileSync(callsLog, "utf8").trim().split("\n");
  assert.ok(calls.includes("launcher systemd install"));
  assert.ok(calls.includes("systemctl restart memex-qdrant.socket"));
  assert.ok(calls.includes("systemctl restart memex-rest.socket"));
  assert.ok(calls.includes("systemctl restart memex-workers.socket"));
  assert.equal(
    calls.at(-1),
    "systemctl start memex.target memex-pgbackrest.timer",
    `Expected memex.target and memex-pgbackrest.timer to be started last, got:\n${calls.join("\n")}`,
  );
});
