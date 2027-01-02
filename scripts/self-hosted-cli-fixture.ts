import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

export const REPO_ROOT = process.cwd();
export const BIN_MEMEX = path.resolve(
  "client/touchpoints/self-hosting/bin/memex",
);

interface UnitSpec {
  id: string;
  active: string;
  sub: string;
  pid?: number;
  unitFileState?: string;
}

export function createFakeSystemdBin(t: TestContext, units: UnitSpec[]) {
  const root = mkdtempSync(path.join(tmpdir(), "memex-cli-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = path.join(root, "bin");
  const homeDir = path.join(root, "home");
  const stateDir = path.join(homeDir, "state");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  const writeTool = (name: string, script: string) => {
    const file = path.join(binDir, name);
    writeFileSync(file, `#!/bin/sh\nset -eu\n${script}\n`);
    chmodSync(file, 0o755);
  };

  writeTool(
    "uname",
    'if [ "${1:-}" = "-s" ]; then printf "Linux\\n"; else /usr/bin/uname "$@"; fi',
  );

  const unitsJsonPath = path.join(root, "units.json");
  writeFileSync(unitsJsonPath, JSON.stringify(units, null, 2));

  writeTool(
    "systemctl",
    `exec "${process.execPath}" -e '
const fs = require("node:fs");
const units = JSON.parse(fs.readFileSync(${JSON.stringify(unitsJsonPath)}, "utf8"));
const byId = new Map(units.map((u) => [u.id, u]));
const args = process.argv.slice(1);
const cmd = args[0];
if (cmd === "list-unit-files") {
  const patterns = args.slice(1).filter((a) => !a.startsWith("-"));
  const match = (id, pat) => new RegExp("^" + pat.replace(/[-/\\\\^$+?.()|[\\]{}]/g, "\\\\$&").replace(/\\*/g, ".*") + "$").test(id);
  const matched = patterns.length === 0
    ? units
    : units.filter((u) => patterns.some((p) => match(u.id, p)));
  if (matched.length === 0) process.exit(1);
  for (const u of matched) {
    console.log(u.id + " " + (u.unitFileState || "enabled") + " enabled");
  }
  process.exit(0);
}
if (cmd === "show") {
  const ids = args.slice(1).filter((a) => !a.startsWith("-"));
  const blocks = ids.map((id) => {
    const u = byId.get(id) || { id, active: "inactive", sub: "dead", pid: 0 };
    return [
      "Id=" + u.id,
      "ActiveState=" + u.active,
      "SubState=" + u.sub,
      "MainPID=" + (u.pid ?? 0),
    ].join("\\n");
  });
  console.log(blocks.join("\\n\\n"));
  process.exit(0);
}
if (cmd === "status") {
  const id = args.slice(1).find((a) => !a.startsWith("-")) || "memex.target";
  const u = byId.get(id);
  console.log("● " + id + " - " + (u ? u.active : "inactive"));
  process.exit(u && u.active === "active" ? 0 : 3);
}
console.error("Unexpected systemctl args:", args.join(" "));
process.exit(1);
' "$@"`,
  );

  writeTool("journalctl", 'printf "fake journal line\\n"');

  const envFile = path.join(root, "memex.env");
  writeFileSync(envFile, "MEMEX_PUBLIC_ORIGIN=http://127.0.0.1:8088\n");

  const env = {
    PATH: `${binDir}:${process.env.PATH}`,
    MEMEX_NODE_BIN: process.execPath,
    MEMEX_INSTALL_DIR: REPO_ROOT,
    MEMEX_HOME: homeDir,
    MEMEX_ENV_FILE: envFile,
  };

  const runMemex = (...args: string[]) =>
    execFileSync("sh", [BIN_MEMEX, ...args], {
      env,
      encoding: "utf8",
      stdio: "pipe",
    });

  return { root, binDir, homeDir, stateDir, envFile, env, writeTool, runMemex };
}
