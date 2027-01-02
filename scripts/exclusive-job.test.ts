import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";

/** Runs a script with a `ripsaw` that only writes down its arguments. */
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "exclusive-job-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const jobs = join(root, "jobs");
  writeFileSync(join(root, "ripsaw"), '#!/bin/sh\necho "$@" >> "$JOBS"\n', {
    mode: 0o755,
  });
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, args, {
      env: {
        ...process.env,
        CI: "",
        DEV_SLOT_BYPASS: "",
        JOBS: jobs,
        DEV_SLOT_LIMITED_TASK: "",
        PATH: root + delimiter + process.env.PATH,
        RIPSAW_ACTIVE: "",
        ...env,
      },
      encoding: "utf8",
      timeout: 60_000,
    });
  return {
    run,
    jobs: () => (existsSync(jobs) ? readFileSync(jobs, "utf8") : ""),
  };
}

const module = new URL("./dev/exclusive-job.mjs", import.meta.url).href;
const schedule = [
  "--input-type=module",
  "-e",
  `import { scheduleExclusiveJob } from ${JSON.stringify(module)};
scheduleExclusiveJob(120);
console.log("started");`,
];

test("Ripsaw runs one benchmark or phone review at a time", (t) => {
  const { run, jobs } = setup(t);
  const { status, stdout, stderr } = run(schedule);

  assert.equal(status, 0, stderr);
  assert.equal(stdout, "");
  assert.match(
    jobs(),
    /^run -j [^ ]+:ci-local-project -t 7200s --max-job 1 -- .*\n$/,
  );
});

test("the job of the phone review starts it, and another job refuses it", (t) => {
  const { run, jobs } = setup(t);
  const own = run(schedule, {
    RIPSAW_ACTIVE: "1",
    DEV_SLOT_LIMITED_TASK: "ci-local-project",
  });
  const other = run(schedule, { RIPSAW_ACTIVE: "1" });

  assert.equal(own.stdout, "started\n", own.stderr);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /outside other Ripsaw jobs/);
  assert.equal(jobs(), "");
});

test("a skipped phone review is not a job", (t) => {
  const { run, jobs } = setup(t);
  const review = join(import.meta.dirname, "dev/local-mobile-review.mjs");
  const { status, stdout, stderr } = run([review, "--base", "HEAD"]);

  assert.equal(status, 0, stderr);
  assert.match(stdout, /Skipped mobile E2E/);
  assert.equal(jobs(), "");
});
