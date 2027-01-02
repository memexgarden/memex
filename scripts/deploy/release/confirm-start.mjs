/* oxlint-disable no-console */
// Asks the operator before a release that a person or an agent started by hand.
// The operations repository asks, because only it can reach the approval
// service. The run ends as failed when the operator denies it or does not
// answer. `release-confirm.yml` skips this step for an automatic release.
import { randomUUID } from "node:crypto";
import { runOpsWorkflow } from "./ops-run.mjs";

const { GH_TOKEN, OPS_REPOSITORY, GITHUB_RUN_ID } = process.env;
if (!GH_TOKEN || !OPS_REPOSITORY || !GITHUB_RUN_ID) {
  console.error(
    "Missing the secret MEMEX_OPS_DISPATCH_TOKEN or the variable OPS_REPOSITORY, so nobody can approve this release.",
  );
  process.exit(1);
}

const requestId = randomUUID();
console.log(
  "This release was started by hand. It waits up to 10 minutes for the operator's approval.",
);
await runOpsWorkflow({
  repository: OPS_REPOSITORY,
  workflow: "confirm-release.yml",
  displayTitle: `confirm release ${requestId}`,
  inputs: { run_id: GITHUB_RUN_ID, request_id: requestId },
});
console.log("The operator approved this release.");
