import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { withFolderLock } from "../../testing/e2e/scripts/folder-lock.mjs";
import { phase } from "./release-timing.mjs";

// The reviewer owns its cache, including PR text, merge base, approvals and
// incomplete model runs. Let it recheck all of these *after* the first writer.
const root = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
  encoding: "utf8",
}).trim();
const queued = phase("review queue");
const started = Date.now();
let warned = false;
await withFolderLock(
  join(root, "review-local.lock"),
  async () => {
    queued();
    if (process.env.AGENT_REVIEW_RESULT && process.argv.length === 2) {
      const check = spawnSync(
        process.execPath,
        ["scripts/dev/verify-ui.mjs", "--changed"],
        { stdio: "inherit" },
      );
      if (check.error) throw check.error;
      if (check.status !== 0) {
        process.exitCode = 2;
        return;
      }
    }
    const done = phase("review");
    try {
      await import("../agent-review-local.ts");
      done(process.exitCode ?? 0);
    } catch (error) {
      done(1);
      throw error;
    }
  },
  {
    onWait() {
      if (!warned && Date.now() - started >= 60_000) {
        process.stderr.write(
          "Waiting one minute for another review to finish in this checkout.\n",
        );
        warned = true;
      }
    },
  },
);
