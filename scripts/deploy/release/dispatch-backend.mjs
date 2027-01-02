/* oxlint-disable no-console */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runOpsWorkflow } from "./ops-run.mjs";

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const token = process.env.GH_TOKEN || "";
  const opsRepo = process.env.OPS_REPOSITORY || "";
  const targetIds = process.env.BACKEND_TARGET_IDS || "";
  const rehearsal = process.env.REHEARSAL === "true" ? "true" : "false";

  if (!token) {
    console.error(
      "Missing required secret MEMEX_OPS_DISPATCH_TOKEN for backend release.",
    );
    process.exit(1);
  }
  if (!opsRepo) {
    console.error(
      "Missing required variable OPS_REPOSITORY for backend release.",
    );
    process.exit(1);
  }

  const requestId = randomUUID();
  const mode = rehearsal === "true" ? "rehearsal" : "release";
  console.log(
    `Dispatching ${opsRepo} release-backend.yml (request_id=${requestId}, targets=${targetIds})`,
  );
  await runOpsWorkflow({
    repository: opsRepo,
    workflow: "release-backend.yml",
    displayTitle: `backend ${mode} ${requestId}`,
    inputs: {
      product_repository: process.env.GITHUB_REPOSITORY || "",
      product_sha: process.env.PRODUCT_SHA || "",
      request_id: requestId,
      targets: targetIds,
      hashes: process.env.HASHES_JSON || "",
      rehearsal,
      // Also without artifacts: the run shows who started this release.
      product_run_id: process.env.GITHUB_RUN_ID || "",
      ...(process.env.HAS_ARTIFACTS === "true" && {
        artifact_name: process.env.ARTIFACT_NAME || "",
        artifact_manifest: process.env.ARTIFACT_MANIFEST || "",
      }),
    },
  });
}
