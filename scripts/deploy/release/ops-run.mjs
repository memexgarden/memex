/* oxlint-disable no-console -- The release log shows which run it waits for. */
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Starts a workflow of the operations repository and waits for its end. It
 * throws when the run fails. `displayTitle` is the `run-name` of that workflow
 * and contains the request id, because GitHub does not return the new run.
 *
 * @param {{ repository: string, workflow: string, inputs: Record<string, string>, displayTitle: string }} request
 */
export async function runOpsWorkflow(
  { repository, workflow, inputs, displayTitle },
  {
    gh = (/** @type {string[]} */ args) =>
      execFileSync("gh", args, { encoding: "utf8" }),
    watch = (/** @type {string[]} */ args) => {
      execFileSync("gh", args, { stdio: "inherit" });
    },
    wait = (/** @type {number} */ delay) => sleep(delay),
    log = console.log,
  } = {},
) {
  gh([
    "workflow",
    "run",
    workflow,
    "-R",
    repository,
    ...Object.entries(inputs).flatMap(([name, value]) => [
      "-f",
      `${name}=${value}`,
    ]),
  ]);
  const list = [
    "run",
    "list",
    "-R",
    repository,
    "--workflow",
    workflow,
    "--event",
    "workflow_dispatch",
    "--limit",
    "20",
    "--json",
    "databaseId,displayTitle",
  ];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const run = JSON.parse(gh(list)).find(
      (/** @type {{ displayTitle: string }} */ entry) =>
        entry.displayTitle === displayTitle,
    );
    if (run) {
      log(`Watching ${repository} run ${run.databaseId} (${displayTitle})`);
      watch([
        "run",
        "watch",
        String(run.databaseId),
        "-R",
        repository,
        "--exit-status",
      ]);
      return;
    }
    await wait(5000);
  }
  throw new Error(
    `Timed out waiting for the ${repository} run '${displayTitle}'.`,
  );
}
