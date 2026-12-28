import { phase } from "../dev/release-timing.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { limitCheckWorkers } from "../checks/local-workers.mjs";
import { runProjectChecks } from "../run-ci-checks.ts";

const pattern = process.argv[2];
const concurrency = process.env.MEMEX_CHECK_CONCURRENCY || "2";
if (!/^\/.+\/$/.test(pattern) || !/^[1-9]\d*$/.test(concurrency)) {
  throw new Error(
    "Expected a /check pattern/ and a positive check concurrency.",
  );
}
process.env.MEMEX_FULL_CHECK_CONFIRMED = "1";
if (process.env.CI) {
  const result = spawnSync(
    "pnpm",
    [
      "run",
      "--workspace-concurrency=" + concurrency,
      "--aggregate-output",
      "--no-bail",
      pattern,
    ],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else {
  const finish = phase("static checks");
  limitCheckWorkers(process.env);
  process.exitCode = await runProjectChecks(
    fileURLToPath(new URL("../..", import.meta.url)),
    pattern.slice(1, -1),
    Number(concurrency),
  );
  finish(process.exitCode);
}
