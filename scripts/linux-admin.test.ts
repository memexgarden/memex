import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";

import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { requestAdmin } from "../server/launcher/admin-client.mjs";
import { presetForRequest } from "../server/launcher/admin-presets.mjs";
import {
  checkAdminInstall,
  protectedPath,
} from "../server/launcher/admin-units.mjs";
import {
  authorizeAdminRequest,
  unitEnvironment,
} from "../server/launcher/linux-admin.mjs";
import profiles from "../server/launcher/performance-profiles.json" with { type: "json" };

test("a systemd installation gives only the service group access to admin operations", () => {
  const output = execFileSync(
    process.execPath,
    [
      "server/launcher/cli.mjs",
      "systemd",
      "render",
      "--user",
      "memex",
      "--env-file",
      "/dev/null",
    ],
    { encoding: "utf8" },
  );
  const units = new Map(
    output.split(/^# === /m).map((unit) => {
      const [name, body] = unit.split(" ===\n");
      return [name, body] as const;
    }),
  );
  assert.match(
    units.get("memex-core.service") ?? "",
    /^Environment=MEMEX_PERFORMANCE_PRESETS_ONLY=true$/m,
  );
  const socket = units.get("memex-admin.socket") ?? "";
  assert.match(socket, /^SocketGroup=memex$/m);
  assert.match(socket, /^SocketMode=0660$/m);
  const admin = units.get("memex-admin@.service") ?? "";
  assert.match(admin, /^StandardInput=socket$/m);
  assert.doesNotMatch(admin, /EnvironmentFile=|PartOf=memex.target/);
  const runner = units.get("memex-operations.service") ?? "";
  assert.match(runner, /^User=memex$/m);
  assert.doesNotMatch(runner, /PartOf=memex.target/);
  assert.match(units.get("memex-operations.path") ?? "", /PathExistsGlob=/);
});

test("only a fixed restart or a complete catalogue preset reaches the helper", () => {
  assert.deepEqual(authorizeAdminRequest({ operation: "restart" }, null), {
    operation: "restart",
  });
  for (const { id } of profiles.presets) {
    const values = Object.fromEntries(
      profiles.settings.map((setting) => [
        setting.id,
        setting.values[id as keyof typeof setting.values],
      ]),
    );
    const preset = presetForRequest({ operation: "performance", values });
    const result = authorizeAdminRequest(
      { operation: "performance", preset },
      null,
    );
    assert.deepEqual(
      result.values,
      Object.fromEntries(
        profiles.settings.map((setting) => [
          setting.env,
          String(values[setting.id]),
        ]),
      ),
    );
    assert.throws(() =>
      presetForRequest({
        operation: "performance",
        values: { ...values, PATH: "/tmp" },
      }),
    );
  }
  for (const request of [
    { operation: "restart", service: "ssh" },
    { operation: "performance", preset: "eco", envFile: "/tmp" },
    { operation: "performance", preset: "../normal" },
    { operation: "update", release: {} },
    { operation: "restore" },
  ])
    assert.throws(() => authorizeAdminRequest(request, null));
  assert.throws(
    () =>
      checkAdminInstall({
        repoRoot: tmpdir(),
        nodeBin: process.execPath,
        user: "memex",
      }),
    /root-owned|Unsafe link/,
  );
});

test("service settings cannot change the admin launcher's programs or paths", () => {
  assert.deepEqual(
    unitEnvironment(
      [
        "NODE_OPTIONS=--import=/tmp/preload.mjs",
        "LD_PRELOAD=/tmp/library",
        "MEMEX_NODE_BIN=/tmp/node",
        "MEMEX_REPO_ROOT=/tmp",
        "PATH=/tmp",
        "MEMEX_REST_BACKEND_PORT=3000\nExecStart=/tmp/other",
        "MEMEX_LAUNCHER_PORT_OFFSET=1",
        "MEMEX_WORKERS_ENABLED=false",
      ].join("\n"),
    ),
    {
      MEMEX_REST_BACKEND_PORT: "3000",
      MEMEX_LAUNCHER_PORT_OFFSET: "1",
      MEMEX_WORKERS_ENABLED: "false",
    },
  );
});

test("a failed helper request reaches the caller instead of reporting a restart", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "mx-"));
  const socketPath = path.join(root, "admin");
  const server = createServer({ allowHalfOpen: true }, (client) => {
    let data = "";
    client.on("data", (chunk) => {
      data += chunk;
    });
    client.on("end", () => {
      const request = authorizeAdminRequest(JSON.parse(data), null);
      client.end(request.operation === "restart" ? "failed\n" : "ok\n");
    });
  });
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socketPath);
  await once(server, "listening");
  await assert.rejects(
    Effect.runPromise(requestAdmin({ operation: "restart" }, socketPath)),
    /failed/,
  );
  await Effect.runPromise(
    requestAdmin({ operation: "performance", preset: "eco" }, socketPath),
  );
});

test(
  "an invalid queued preset leaves a visible failure and does not touch the env file",
  { skip: process.getuid?.() === 0 },
  (t) => {
    const home = mkdtempSync(path.join(tmpdir(), "memex-ops-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const directory = path.join(home, "operations");
    mkdirSync(directory);
    const file = path.join(directory, "performance-request-invalid.json");
    const env = path.join(home, "memex.env");
    writeFileSync(env, "");
    writeFileSync(
      file,
      JSON.stringify({ operation: "performance", values: { PATH: home } }),
    );
    const result = spawnSync(
      process.execPath,
      [
        "client/touchpoints/self-hosting/ops/runner.mjs",
        "process-admin-requests",
      ],
      {
        env: {
          MEMEX_INSTALL_DIR: process.cwd(),
          MEMEX_STATE_ROOT: home,
          MEMEX_ENV_FILE: env,
        },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(
      JSON.parse(readFileSync(file + ".error", "utf8")).error,
      /built-in/,
    );
    assert.equal(
      JSON.parse(readFileSync(file + ".failed", "utf8")).operation,
      "performance",
    );
    assert.equal(readFileSync(env, "utf8"), "");
  },
);

test(
  "malformed admin requests never leak their contents into diagnostics",
  { skip: process.getuid?.() === 0 },
  (t) => {
    const home = mkdtempSync(path.join(tmpdir(), "memex-admin-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, "operations", "update-request.json");
    mkdirSync(path.dirname(file));
    const malformed = "private-request-data";
    writeFileSync(file, malformed);
    for (const args of [
      ["server/launcher/linux-admin.mjs"],
      [
        "client/touchpoints/self-hosting/ops/runner.mjs",
        "process-admin-requests",
      ],
    ]) {
      const result = spawnSync(process.execPath, args, {
        input: malformed,
        encoding: "utf8",
        env: { MEMEX_STATE_ROOT: home, MEMEX_INSTALL_DIR: process.cwd() },
      });
      assert.equal(result.status, 1);
      assert.doesNotMatch(result.stderr + result.stdout, /private-request/);
    }
    assert.doesNotMatch(
      readFileSync(file + ".error", "utf8"),
      /private-request/,
    );
  },
);

test("protectedPath rejects paths under a non-protected parent directory", (t) => {
  const parent = mkdtempSync(path.join(tmpdir(), "memex-unprotected-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const child = path.join(parent, "current");
  mkdirSync(child);
  assert.throws(
    () => protectedPath(child),
    /Memex admin requires a root-owned, protected path:/,
  );
});

test("Linux CI release script provisions install and Node roots outside shared /opt", () => {
  const script = readFileSync("scripts/ci/self-hosted-test/linux.sh", "utf8");
  assert.doesNotMatch(script, /\/opt\/memex/);
  assert.match(
    script,
    /install_dir=\$\{MEMEX_INSTALL_DIR:-\/srv\/memex\/current\}/,
  );
  assert.match(script, /node_root_dst=\/srv\/memex-test-node/);
  assert.match(script, /--install-dir "\$install_dir"/);
  assert.match(script, /TAR_OPTIONS="--no-same-owner --no-same-permissions"/);
  assert.match(script, /systemctl is-active memex-admin\.socket/);
  assert.match(script, /systemctl is-active memex-operations\.path/);
});
