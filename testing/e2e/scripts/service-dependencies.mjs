import path from "node:path";
import { withFolderLock } from "./folder-lock.mjs";
import { e2eRoot, log, repoRoot, runInherit } from "./namespace-build.mjs";

/**
 * Installs the packages of the two services that have their own lockfile
 * outside the workspace, so a root install leaves them out. Their production
 * image installs them the same way. Several namespaces can start at once.
 */
export function installServiceDependencies() {
  return withFolderLock(
    path.join(e2eRoot, "_service-dependencies.lock"),
    async () => {
      for (const service of ["auth", "storage-gateway"]) {
        // Run inside the service directory so Corepack reads that package's
        // own packageManager field instead of the monorepo root's.
        await runInherit(
          "pnpm",
          ["install", "--frozen-lockfile", "--prod", "--ignore-workspace"],
          { cwd: path.join(repoRoot, "server/services/railway", service) },
        );
      }
    },
    { onWait: () => log("Waiting for another install of the services...") },
  );
}
