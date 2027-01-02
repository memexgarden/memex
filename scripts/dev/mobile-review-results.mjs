import { execFileSync } from "node:child_process";
import { availableParallelism, loadavg, totalmem } from "node:os";

export function reviewWorkers({
  requested = process.env.MEMEX_MOBILE_REVIEW_WORKERS ?? "3",
  cores = availableParallelism(),
  load = loadavg()[0],
  memory = totalmem(),
  free = NaN,
} = {}) {
  if (!["1", "2", "3"].includes(requested))
    throw new Error("MEMEX_MOBILE_REVIEW_WORKERS must be 1, 2 or 3.");
  if (
    requested === "1" ||
    load >= cores ||
    cores < 8 ||
    memory < 24 * 1024 ** 3
  )
    return 1;
  if (Number.isNaN(free)) {
    try {
      const pressure = execFileSync("memory_pressure", ["-Q"], {
        encoding: "utf8",
      });
      free = Number(/free percentage: (\d+)%/.exec(pressure)?.[1]);
    } catch {
      return 1;
    }
  }
  if (!(free >= 30)) return 1;
  return Math.min(Number(requested), cores >= 12 && free >= 40 ? 3 : 2);
}

// The runner gives repeats separate IDs. The file and full title stay the same.
const identity = ({ file, titlePath }) => JSON.stringify([file, titlePath]);

export function reviewSelection({ pairs, platform, previous, buildKey }) {
  if (
    !pairs.length ||
    pairs.some((p) => p.target !== platform || p.disposition !== "run")
  )
    throw new Error(`Empty or unrunnable ${platform} mobile selection.`);
  const tests = pairs.map(identity);
  if (new Set(tests).size !== tests.length)
    throw new Error("Ambiguous mobile test titles.");
  if (
    previous?.buildKey === buildKey &&
    previous.firstFailure &&
    Array.isArray(previous.passed) &&
    Array.isArray(previous.failed)
  ) {
    const passed = new Set(previous.passed);
    const failed = new Set(previous.failed);
    if (
      failed.size &&
      passed.size + failed.size === tests.length &&
      tests.every((test) => passed.has(test) !== failed.has(test))
    ) {
      const pending = pairs.filter((pair) => failed.has(identity(pair)));
      return {
        tests,
        pending,
        repeats: 3,
        firstFailure: previous.firstFailure,
      };
    }
  }
  return { tests, pending: pairs, repeats: 1 };
}

const didFail = ({ status }) => status === "failed" || status === "timed-out";

export function reviewResults({ selection, platform, buildKey, shards }) {
  const { tests, pending, repeats } = selection;
  const missing = new Set(
    pending.flatMap((test) =>
      Array.from({ length: repeats }, (_, repeat) =>
        JSON.stringify([identity(test), repeat]),
      ),
    ),
  );
  const failed = new Set();
  let firstFailure = selection.firstFailure;
  let earliest = Infinity;
  for (const { code, run, output } of shards) {
    const selected = run.results.filter((r) => r.selected);
    const failures = selected.filter(didFail);
    // The engine also uses exit 3 for a device operation that failed
    // inside one test. Only a complete report can retain sibling passes.
    const deviceFailure =
      code === 3 &&
      failures.some((r) => {
        const error = r.attempts[0]?.error;
        return error?.code === "ENGINE_FAILURE" && error.phase === "body";
      });
    if (
      !(code === 0 || code === 1 || deviceFailure) ||
      !selected.length ||
      run.errors.length ||
      run.exitCode !== code ||
      run.summary.interrupted ||
      run.summary.flaky ||
      run.summary.skipped ||
      run.status !==
        (code === 0 ? "passed" : deviceFailure ? "error" : "failed") ||
      Boolean(code) !== Boolean(failures.length) ||
      selected.length !== run.summary.selected ||
      selected.length !== run.summary.executed ||
      failures.length !== run.summary.failed ||
      selected.length - failures.length !== run.summary.passed
    )
      throw new Error(`Incomplete mobile run. See ${output}.`);
    for (const r of selected) {
      const test = identity(r);
      if (
        r.targetId !== platform ||
        (r.status !== "passed" && !didFail(r)) ||
        !missing.delete(JSON.stringify([test, r.repeat])) ||
        r.attempts.length !== 1 ||
        r.attempts[0].status !== r.status ||
        r.attempts[0].cleanup !== "complete" ||
        r.attempts[0].secondaryErrors.length
      )
        throw new Error(`Unexpected mobile test result. See ${output}.`);
      if (didFail(r)) {
        const { startedAt, durationMs } = r.attempts[0];
        const finished = Date.parse(startedAt) + durationMs;
        if (!selection.firstFailure && (!firstFailure || finished < earliest)) {
          firstFailure = output;
          earliest = finished;
        }
        failed.add(test);
      }
    }
  }
  if (missing.size) throw new Error("Missing mobile test results.");
  const code = shards.find((s) => s.code !== 0)?.code ?? 0;
  return {
    code,
    firstFailure,
    partial: code
      ? {
          buildKey,
          firstFailure,
          failed: [...failed],
          passed: tests.filter((test) => !failed.has(test)),
        }
      : undefined,
  };
}
