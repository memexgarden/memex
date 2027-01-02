import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const seconds = (ms) => (ms / 1000).toFixed(1) + "s";

function logFile() {
  return join(git("rev-parse", "--absolute-git-dir"), "release-times.jsonl");
}

// Jobs can overlap. Keep their intervals instead of adding them to wall time.
export function phase(name, start = Date.now()) {
  const run = process.env.MEMEX_RELEASE_RUN;
  if (!run || process.env.MEMEX_RELEASE_ROOT !== process.cwd()) return () => {};
  const file = logFile();
  return (status = 0) => {
    appendFileSync(
      file,
      JSON.stringify({ run, name, start, end: Date.now(), status }) + "\n",
    );
  };
}

export function startRelease(name) {
  const start = Date.now();
  const head = git("rev-parse", "HEAD");
  process.env.MEMEX_RELEASE_ROOT = process.cwd();
  process.env.MEMEX_RELEASE_RUN = [head, start, process.pid].join("/");
  const finish = phase(name, start);
  process.on("exit", (code) => {
    finish(code);
    process.stderr.write(
      `[release] ${name} took ${seconds(Date.now() - start)}. See pnpm run pr:timings.\n`,
    );
  });
}

export function report(records, head) {
  return records
    .filter((row) => row.run.startsWith(head + "/"))
    .sort((a, b) => a.start - b.start)
    .map((row) =>
      [
        new Date(row.start).toISOString(),
        row.name,
        seconds(row.end - row.start),
        row.status === 0 ? "ok" : "exit " + row.status,
      ].join("  "),
    )
    .join("\n");
}

if (import.meta.main) {
  const head = git("rev-parse", "HEAD");
  const file = logFile();
  const rows = existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  process.stdout.write(
    `Local intervals for ${head.slice(0, 12)} (overlap included)\n${report(rows, head) || "No local runs recorded."}\n`,
  );
  if (process.argv.includes("--ci")) {
    const { workflow_runs: runs } = JSON.parse(
      execFileSync(
        "gh",
        [
          "api",
          `repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}`,
        ],
        { encoding: "utf8" },
      ),
    );
    for (const run of runs) {
      const queued =
        Date.parse(run.run_started_at) - Date.parse(run.created_at);
      const duration =
        run.status === "completed"
          ? seconds(Date.parse(run.updated_at) - Date.parse(run.run_started_at))
          : run.status;
      process.stdout.write(
        `${run.created_at}  ${run.display_title}  start delay ${seconds(queued)}  run ${duration}  ${run.conclusion ?? ""}\n`,
      );
    }
  }
}
