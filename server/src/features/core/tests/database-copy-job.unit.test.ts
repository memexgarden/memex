import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  authorize,
  steps,
} from "../../../../scripts/database/cutover/authorize.mjs";

const JOB = fileURLToPath(
  new URL("../../../../services/database-copy/run.sh", import.meta.url),
);
const SOURCE = "postgres://u:p@old.example/memex";
const TARGET = "postgres://u:p@new.example/memex";
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "memex-copy-job-"));
  // Prints each command in place of running it. The job runs in /app.
  writeFileSync(path.join(folder, "node"), '#!/bin/sh\necho "$*"\n');
  chmodSync(path.join(folder, "node"), 0o755);
  writeFileSync(
    path.join(folder, "run.sh"),
    readFileSync(JOB, "utf8").replace("cd /app", "cd ."),
  );
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function run(env: Record<string, string>): string {
  return execFileSync("sh", [path.join(folder, "run.sh")], {
    encoding: "utf8",
    stdio: "pipe",
    env: {
      PATH: `${folder}:/usr/bin:/bin`,
      CUTOVER_SOURCE_URL: SOURCE,
      CUTOVER_TARGET_URL: TARGET,
      MEMEX_DELTA_SINCE: "2026-12-01T00:00:00Z",
      MEMEX_DELTA_SWITCHED_AT: "now",
      ...env,
    },
  });
}

it.each(["copy", "prepare-delta", "delta", "resume-jobs"])(
  "passes the confirmed target to %s, and refuses the step without it",
  (step) => {
    expect(() => run({ MEMEX_COPY_STEP: step })).toThrow(
      "Set CUTOVER_CONFIRM_TARGET",
    );

    const command = run({
      MEMEX_COPY_STEP: step,
      CUTOVER_CONFIRM_TARGET: "new.example:5432/memex",
    })
      .split("\n")
      .find((line) => line.includes(`cutover/index.mjs ${step} `));
    const args = command?.split(" ") ?? [];
    expect(steps).toContain(step);
    expect(
      authorize({
        step,
        apply: args.includes("--apply"),
        urls: { source: SOURCE, target: TARGET },
        confirmed: { target: args[args.indexOf("--confirm-target") + 1] },
      }),
    ).toEqual(["target"]);
  },
);
