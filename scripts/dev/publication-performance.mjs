import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function sameCommit(before, after) {
  return (
    before.base === after.base &&
    before.head === after.head &&
    sameInputs(before, after)
  );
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

// A successful composite action also covers the "nothing to measure" case.
// Require the actual hosted result, including the hash of the tested merge.
function draftPass(current) {
  const pr = JSON.parse(
    gh("pr", "view", "--json", "number,state,headRefOid,isCrossRepository,url"),
  );
  if (
    pr.state !== "OPEN" ||
    pr.isCrossRepository ||
    pr.headRefOid !== current.head
  )
    return;
  const actions = "repos/{owner}/{repo}/actions";
  const { workflow_runs } = JSON.parse(
    gh(
      "api",
      `${actions}/workflows/ci.yml/runs?event=pull_request&head_sha=${current.head}&per_page=100`,
    ),
  );
  const latest = workflow_runs
    .filter(
      (run) =>
        run.head_sha === current.head &&
        run.display_title !== "Ignored label" &&
        run.pull_requests.some((pull) => pull.number === pr.number),
    )
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (latest?.display_title !== "Draft CI" || latest.event !== "pull_request")
    return;
  const url = pr.url.replace(/\/pull\/\d+$/, "/actions/runs/" + latest.id);
  if (latest.html_url !== url) return;
  const { jobs } = JSON.parse(
    gh("api", `${actions}/runs/${latest.id}/jobs?filter=latest&per_page=100`),
  );
  const job = jobs.find((entry) => entry.name === "Rendering benchmark");
  if (
    job?.status !== "completed" ||
    job.conclusion !== "success" ||
    job.head_sha !== current.head ||
    !job.labels.some((label) => label.startsWith("ubuntu-"))
  )
    return;
  const dir = mkdtempSync(join(tmpdir(), "render-evidence-"));
  try {
    gh(
      "run",
      "download",
      String(latest.id),
      "--name",
      `render-benchmark-${current.head}`,
      "--dir",
      dir,
    );
    const pass = JSON.parse(readFileSync(join(dir, "passed.json"), "utf8"));
    if (valid(pass, current, "hosted")) return { url, pass };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
  const project = await loadProject();
  if (mode === "skip") {
    const reason = process.env.RENDER_SKIP_REASON?.trim();
    if (!reason) throw new Error("Set RENDER_SKIP_REASON");
    return log(`SKIPPED: ${reason}. No pass recorded.`);
  }
  if (!project) {
    if (mode === "fresh" || mode === "ci")
      throw new Error("No benchmark registered.");
    return log("No benchmark registered.");
  }
  const automatic = mode !== "fresh" && mode !== "ci";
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
  if (mode !== "ci" && reuseLocal(project, before, readPasses())) return;
  if (
    mode === "ci" ||
    (automatic &&
      process.env.MEMEX_PREFER_RENDER_CI === "1" &&
      !process.env.MEMEX_RENDER_QUEUED_AT &&
      process.env.MEMEX_RELEASE_ROOT === process.cwd())
  ) {
    let result;
    try {
      result = draftPass(before);
    } catch (error) {
      log(`Could not read Draft CI evidence (${error.code ?? error.name}).`);
    }
    if (result && sameCommit(before, inputs(project, base))) {
      return replay(
        project,
        result.pass,
        `Linux Draft CI rendering pass from ${result.url}`,
      );
    }
    if (mode === "ci") {
      throw new Error(
        "No verified Linux Draft CI rendering pass for these inputs.",
      );
    }
    log("No matching Draft CI evidence. Measuring locally.");
  }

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

await main();
