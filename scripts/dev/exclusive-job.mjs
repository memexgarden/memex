import { scheduleScript } from "../dev-slot.ts";

/**
 * Continues this script as the only publication benchmark or phone review of all
 * worktrees. Ripsaw starts the script again from its first line. Another run
 * would change the measured times, and two phone reviews make each other fail.
 * Without Ripsaw the script continues at once, next to other runs.
 */
export function scheduleExclusiveJob(maxMinutes) {
  scheduleScript("ci-local-project", { maxJobs: 1, maxMinutes });
}
