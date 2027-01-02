import { readFile } from "node:fs/promises";
import path from "node:path";
import { Cause, Effect } from "effect";
import { messageOf } from "../../../../server/launcher/operations-lock.mjs";
import { applyRailwayRelease } from "./railway-adapter.mjs";
import { applyNativeRelease } from "./native-release.mjs";
import { io } from "./backup-retention.mjs";

export const applyUpdate = Effect.fnUntraced(function* ({
  release,
  nativeOptions,
  managedDeployment,
  installSignedRelease,
  resumeInstalled,
  stateRoot,
  log,
  createBackup,
  atomicJson,
  fromVersion,
  waitForPublicReadiness,
}) {
  if (!release?.version)
    throw new Error("Update request is missing release metadata");
  const statusPath = path.join(stateRoot, "last-update.json");
  const existing = yield* io(() => readFile(statusPath, "utf8")).pipe(
    Effect.map(JSON.parse),
    Effect.catchIf(
      (error) => error?.code === "ENOENT",
      () => Effect.succeed(null),
    ),
  );
  if (resumeInstalled) {
    if (
      existing?.toVersion !== release.version ||
      !["running", "complete"].includes(existing.state)
    )
      throw new Error("No matching update to resume");
    if (existing.state === "complete") return;
  }
  const running =
    existing?.state === "running" && existing.toVersion === release.version
      ? existing
      : {
          state: "running",
          startedAt: new Date().toISOString(),
          fromVersion,
          toVersion: release.version,
        };
  const save = (value) => io(() => atomicJson(statusPath, value));
  yield* save(running);
  const recordPreviousVersion = (version) => {
    if (!version || running.fromVersion === version) return Promise.resolve();
    running.fromVersion = version;
    return atomicJson(statusPath, running);
  };
  yield* Effect.gen(function* () {
    if (
      !resumeInstalled &&
      release.requiresBackup !== false &&
      !running.backupCompletedAt
    ) {
      const backup = yield* io(() =>
        createBackup(`before-update-${release.version}`),
      );
      running.backupCompletedAt = backup.completedAt;
      running.backupId = backup.backupId;
      yield* save(running);
    }
    if (installSignedRelease) {
      yield* installSignedRelease;
    } else if (!resumeInstalled) {
      const options = { release, log, recordPreviousVersion };
      const result = yield* managedDeployment
        ? applyRailwayRelease(options)
        : applyNativeRelease({ ...nativeOptions, ...options, stateRoot });
      running.fromVersion ??= result.previousVersion ?? null;
    }
    yield* io(() => waitForPublicReadiness());
    if (resumeInstalled) yield* resumeInstalled;
    yield* save({
      state: "complete",
      completedAt: new Date().toISOString(),
      fromVersion: running.fromVersion,
      toVersion: release.version,
      version: release.version,
    });
    log(`Update to ${release.version} completed`);
  }).pipe(
    Effect.tapCause((cause) =>
      save({
        state: "failed",
        failedAt: new Date().toISOString(),
        fromVersion: running.fromVersion,
        toVersion: release.version,
        error:
          installSignedRelease || resumeInstalled
            ? "The signed update failed. Check the Memex admin service journal."
            : messageOf(Cause.squash(cause)),
        recovery:
          "Use memex restore or switch the release symlink back only when release notes mark migrations reversible.",
      }),
    ),
  );
});
