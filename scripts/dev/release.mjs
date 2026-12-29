import { spawnSync } from "node:child_process";
import { phase, startRelease } from "./release-timing.mjs";

const step = process.argv[2] ?? "all";
const publishes = ["ship-all", "push-all"].includes(step);
if (publishes || step === "draft" || step === "all") startRelease(step);

if (publishes || step === "ship" || step === "push") {
  const { requireMigrationOrder } = await import("../merge-queue.ts");
  const finish = phase("migration order");
  requireMigrationOrder();
  finish();
}
// Full hosted CI starts when pr-ready adds the draft label or pushes a
// revision. Stop before either operation on open findings, and before the slow
// phone tests, because the fix for a finding can make them run again. The
// publication step checks the saved review again after integrating main.
if (publishes && process.argv.length <= 4) {
  const { mode } = await import("../pr-remote.ts");
  const remote =
    process.argv[3] === "--remote" || (!process.argv[3] && mode() === "remote");
  if (remote) {
    const review = spawnSync(
      process.execPath,
      ["scripts/pr-ready.ts", "review-if-needed"],
      { stdio: "inherit" },
    );
    if (review.error) throw review.error;
    if (review.status !== 0) process.exit(review.status ?? 1);
  }
}
if (publishes) {
  const finish = phase("mobile review");
  const result = spawnSync(
    process.execPath,
    ["scripts/dev/local-mobile-review.mjs"],
    {
      stdio: "inherit",
    },
  );
  finish(result.status ?? 1);
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  if (!process.argv.includes("--local"))
    process.env.MEMEX_PREFER_RENDER_CI = "1";
}
await import("../pr-ready.ts");
if (publishes) {
  const { queueShippedPull } = await import("../merge-queue.ts");
  const finish = phase("merge queue");
  await queueShippedPull();
  finish();
}
