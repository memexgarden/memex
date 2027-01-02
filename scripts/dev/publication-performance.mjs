import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  baseRef,
  changedInputs,
  inputKey,
  loadProject,
} from "../../testing/performance/project.mjs";
import { compared } from "../../testing/performance/report.mjs";
import { withStallWatch } from "../dev-slot.ts";
import { phase } from "./release-timing.mjs";
import { scheduleExclusiveJob } from "./exclusive-job.mjs";
import { measurementKey } from "./render-benchmark-inputs.mjs";

const cache = ".cache/render-benchmark";
const passes = join(cache, "passes.json");
const evidence = join(cache, "passed.json");
const reuse = join(cache, "reused.json");
const mode = process.env.RENDER_BENCHMARK;
const log = (line) => process.stdout.write(`[render-benchmark] ${line}\n`);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const gitIn = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function isAncestor(cwd, commit, head) {
  const result = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", commit, head],
    { cwd, stdio: "ignore" },
  );
  return result.status === 0;
}

/**
 * Picks the baseline commit for scheduled `main` runs: the commit of the
 * last successful scheduled run on `main`. Returns `firstRun: true` when no
 * earlier successful scheduled run exists.
 */
export function resolveScheduleBase({
  cwd = process.cwd(),
  env = process.env,
  ghApi = /** @type {((endpoint: string) => unknown) | undefined} */ (
    undefined
  ),
} = {}) {
  const repo = env.GITHUB_REPOSITORY;
  if (!ghApi && !repo) {
    throw new Error(
      "GITHUB_REPOSITORY is required to resolve the scheduled benchmark baseline.",
    );
  }
  const head = gitIn(cwd, "rev-parse", "HEAD");
  const endpoint = `repos/${repo}/actions/workflows/rendering-benchmark.yml/runs?branch=main&event=schedule&status=success&per_page=20`;
  const raw = ghApi ? ghApi(endpoint) : gh("api", endpoint);
  const data = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(data?.workflow_runs)) {
    throw new Error(
      "GitHub workflow runs response did not include workflow_runs.",
    );
  }
  for (const run of data.workflow_runs) {
    if (
      run?.event === "schedule" &&
      typeof run?.head_sha === "string" &&
      isAncestor(cwd, run.head_sha, head)
    ) {
      return {
        base: run.head_sha,
        firstRun: false,
        source:
          run.head_sha === head
            ? "last successful scheduled run (HEAD already measured)"
            : "last successful scheduled run",
      };
    }
  }
  return {
    base: "",
    firstRun: true,
    source: "no earlier successful scheduled run",
  };
}

export function formatBenchmarkSummary({
  pass,
  project = null,
  base = "",
  head = "",
  firstRun = false,
  skipped = false,
  failOnReview = false,
}) {
  if (skipped) {
    const refText = base ? ` since \`${base.slice(0, 12)}\`` : "";
    return {
      failed: false,
      markdown: `## Rendering benchmark\n\nSkipped: no rendering input changed${refText}.\n`,
    };
  }
  if (!pass) {
    return {
      failed: Boolean(failOnReview),
      markdown:
        "## Rendering benchmark\n\nMissing benchmark evidence (`.cache/render-benchmark/passed.json`).\n",
    };
  }
  const metricRows =
    pass.summary && Object.keys(pass.summary).length > 0
      ? Object.entries(
          project ? compared(pass.summary, project) : pass.summary,
        ).map(
          ([metric, { median, min, max }]) =>
            `| \`${metric}\` | ${median.toFixed(1)} | ${min.toFixed(1)} | ${max.toFixed(1)} |`,
        )
      : [];
  if (firstRun) {
    const lines = [
      "## Rendering benchmark — FIRST RUN (no comparison)",
      "",
      "No earlier successful scheduled run on `main`. Measured and reported metrics without a comparison.",
      "",
      `- Commit: \`${(pass.head || head).slice(0, 12)}\``,
      ...(pass.runId ? [`- Run ID: \`${pass.runId}\``] : []),
    ];
    if (metricRows.length > 0) {
      lines.push(
        "",
        "<details><summary>Measured metrics (5 runs per width)</summary>",
        "",
        "| Metric | Median | Min | Max |",
        "| --- | ---: | ---: | ---: |",
        ...metricRows,
        "",
        "</details>",
      );
    }
    return { failed: false, markdown: `${lines.join("\n")}\n` };
  }
  const flags = Array.isArray(pass.flags) ? pass.flags : [];
  const failed = Boolean(failOnReview && flags.length > 0);
  const status =
    flags.length > 0
      ? `REGRESSION DETECTED (${flags.length} flag(s))`
      : "PASS (0 regressions)";
  const lines = [
    `## Rendering benchmark — ${status}`,
    "",
    `- Commit: \`${(pass.head || head).slice(0, 12)}\``,
    ...(base ? [`- Baseline ref: \`${base.slice(0, 12)}\``] : []),
    ...(pass.runId ? [`- Run ID: \`${pass.runId}\``] : []),
  ];
  if (flags.length > 0) {
    lines.push(
      "",
      "### Regressions above threshold",
      "",
      "| Metric | Baseline | Measured | Change |",
      "| --- | ---: | ---: | ---: |",
      ...flags.map((flag) => {
        const pct = flag.percent == null ? "new" : `+${flag.percent}%`;
        return `| \`${flag.key}\` | ${flag.prior} | ${flag.median} | ${pct} |`;
      }),
    );
  }
  if (metricRows.length > 0) {
    lines.push(
      "",
      "<details><summary>Compared metrics (5 runs per width)</summary>",
      "",
      "| Metric | Median | Min | Max |",
      "| --- | ---: | ---: | ---: |",
      ...metricRows,
      "",
      "</details>",
    );
  }
  return { failed, markdown: `${lines.join("\n")}\n` };
}

// The merge base, because main moves with each merge of others, also during a
// run. That changes nothing for this branch while the merge base is the same.
function inputs(project, base) {
  return {
    base: git("merge-base", base, "HEAD"),
    head: git("rev-parse", "HEAD"),
    key: inputKey(project),
    inputs: measurementKey(project),
  };
}

function valid(pass, current, runner) {
  return (
    pass?.passed === true &&
    pass.runner === runner &&
    pass.key === current.key &&
    pass.runId &&
    Array.isArray(pass.flags) &&
    pass.summary &&
    Object.keys(pass.summary).length > 0 &&
    Object.values(pass.summary).every(
      (row) => row && [row.median, row.min, row.max].every(Number.isFinite),
    )
  );
}

function replay(project, pass, source) {
  log(`Reusing ${source} (run ${pass.runId}).`);
  const counted = compared(pass.summary, project);
  for (const [metric, { median, min, max }] of Object.entries(pass.summary)) {
    const prefix = metric in counted ? "" : "diagnostic ";
    log(
      `${prefix}${metric} ${median.toFixed(1)} [${min.toFixed(1)}, ${max.toFixed(1)}]`,
    );
  }
  for (const flag of pass.flags) log("REVIEW " + JSON.stringify(flag));
  log(
    `PASS ${pass.flags.length} review flags. Five runs per width, median [min, max].`,
  );
}

function readPasses() {
  try {
    const entries = JSON.parse(readFileSync(passes, "utf8"));
    if (Array.isArray(entries)) return entries;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    if (!(error instanceof SyntaxError)) throw error;
  }
  log("Ignoring invalid local pass cache.");
  return [];
}

function write(file, value) {
  mkdirSync(cache, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value));
  renameSync(temp, file);
}

const save = (entries) => write(passes, entries.slice(0, 10));

// The commit and the merge base decide only whether to measure. They are not
// inputs of the measurement, so a commit of other files keeps the pass.
function sameInputs(pass, current) {
  return pass?.key === current.key && pass.inputs === current.inputs;
}

function reuseLocal(project, current, entries) {
  if (mode === "fresh") return false;
  const pass = entries.find((entry) => sameInputs(entry, current));
  if (!valid(pass, current, "local") || !pass.head) return false;
  replay(project, pass, `local rendering pass of ${pass.head}`);
  if (pass.head !== current.head)
    log(`The inputs are the same at the current head ${current.head}.`);
  // A separate file, so that a reuse never changes the measured evidence.
  write(reuse, {
    ...current,
    runId: pass.runId,
    measuredHead: pass.head,
    reusedAt: new Date().toISOString(),
  });
  return true;
}

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    timeout: 15_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function measure() {
  const child = spawn(
    process.execPath,
    ["testing/performance/check.mjs", "--fresh"],
    {
      stdio: "inherit",
    },
  );
  const forward = (signal) => child.kill(signal);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    const [code, signal] = await once(child, "close");
    if (code !== 0)
      throw new Error(`Rendering benchmark failed (${signal ?? code}).`);
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      "schedule-base": { type: "boolean", default: false },
      "report-summary": { type: "boolean", default: false },
      "fail-on-review": { type: "boolean", default: false },
      "first-run": { type: "boolean", default: false },
      skipped: { type: "boolean", default: false },
      base: { type: "string" },
    },
  });

  if (values["schedule-base"]) {
    const { base, firstRun, source } = resolveScheduleBase();
    log(
      firstRun
        ? `Schedule baseline: none (${source}).`
        : `Schedule baseline: ${base.slice(0, 12)} (${source}).`,
    );
    const output = `base=${base}\nfirst-run=${firstRun}\n`;
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, output);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (values["report-summary"]) {
    const project = await loadProject();
    const head = git("rev-parse", "HEAD");
    const pass =
      !values.skipped && existsSync(evidence)
        ? JSON.parse(readFileSync(evidence, "utf8"))
        : null;
    const { failed, markdown } = formatBenchmarkSummary({
      pass,
      project,
      base: values.base ?? "",
      head,
      firstRun: values["first-run"],
      skipped: values.skipped,
      failOnReview: values["fail-on-review"],
    });
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
    } else {
      process.stdout.write(markdown);
    }
    if (failed) {
      const count = pass?.flags?.length ?? 0;
      process.stderr.write(
        `::error::Rendering benchmark detected ${count} regression(s) above threshold.\n`,
      );
      process.exitCode = 1;
    }
    return;
  }

  if (mode && mode !== "fresh" && mode !== "skip") {
    throw new Error(
      `Unsupported RENDER_BENCHMARK="${mode}". Use "fresh" or "skip".`,
    );
  }
  const project = await loadProject();
  if (mode === "skip") {
    const reason = process.env.RENDER_SKIP_REASON?.trim();
    if (!reason) throw new Error("Set RENDER_SKIP_REASON");
    return log(`SKIPPED: ${reason}. No pass recorded.`);
  }
  if (!project) {
    if (mode === "fresh") throw new Error("No benchmark registered.");
    return log("No benchmark registered.");
  }
  const automatic = mode !== "fresh";
  if (automatic && !project.automatic.local) {
    return log(
      `Automatic local runs are off in ${project.files.registration}.`,
    );
  }
  const base = process.env.MEMEX_PUBLISH_BASE || baseRef();
  if (automatic && !changedInputs(project, base).length) {
    return log(`No rendering input changed since ${base}.`);
  }

  const before = inputs(project, base);
  if (reuseLocal(project, before, readPasses())) return;

  process.env.MEMEX_RENDER_QUEUED_AT ??= String(Date.now());
  scheduleExclusiveJob();
  phase("dashboard queue", Number(process.env.MEMEX_RENDER_QUEUED_AT))();
  await withStallWatch(async () => {
    // Another caller may have finished, or inputs may have changed during the wait.
    const current = inputs(project, base);
    const entries = readPasses();
    if (reuseLocal(project, current, entries)) return;
    const remaining = entries.filter((entry) => !sameInputs(entry, current));
    if (remaining.length !== entries.length) save(remaining);
    rmSync(reuse, { force: true });
    rmSync(evidence, { force: true });
    const finish = phase("dashboard benchmark");
    try {
      await measure();
      finish();
    } catch (error) {
      finish(1);
      throw error;
    }
    const pass = JSON.parse(readFileSync(evidence, "utf8"));
    if (
      !valid(pass, current, "local") ||
      pass.head !== current.head ||
      !sameInputs(current, inputs(project, base))
    ) {
      throw new Error(
        "Rendering evidence is missing or inputs changed during the run.",
      );
    }
    const { runId, flags, summary } = pass;
    save([
      { ...current, passed: true, runner: "local", runId, flags, summary },
      ...remaining,
    ]);
  });
}

if (import.meta.main) {
  await main();
}
