import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("the mobile type check tracks ignored Expo declarations", (t) => {
  const root = resolve(import.meta.dirname, "..");
  const dir = mkdtempSync(join(tmpdir(), "expo-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mobile = "client/touchpoints/mobile";
  mkdirSync(join(dir, mobile), { recursive: true });
  for (const file of ["turbo.json", mobile + "/.gitignore"]) {
    copyFileSync(join(root, file), join(dir, file));
  }
  const { packageManager } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "fixture",
      packageManager,
      scripts: { "check:mobile:tests": "node -v" },
    }),
  );
  writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages: [client/*]\n");
  writeFileSync(
    join(dir, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  );
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  const declaration = join(dir, mobile, "expo-env.d.ts");
  function key() {
    const plan = execFileSync(
      process.execPath,
      [
        join(root, "node_modules/turbo/bin/turbo"),
        "run",
        "//#check:mobile:tests",
        "--dry=json",
      ],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          TURBO_TELEMETRY_DISABLED: "1",
          TURBO_GLOBAL_WARNING_DISABLED: "1",
        },
      },
    );
    return JSON.parse(plan).tasks[0].hash;
  }
  const missing = key();
  writeFileSync(declaration, "declare const version: string;");
  execFileSync("git", ["check-ignore", "-q", declaration], { cwd: dir });
  const created = key();
  writeFileSync(declaration, "declare const version: number;");
  const changed = key();
  assert.equal(new Set([missing, created, changed]).size, 3);
  rmSync(declaration);
  assert.equal(key(), missing);
});
