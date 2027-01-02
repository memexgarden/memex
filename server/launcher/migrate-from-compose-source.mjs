import { Effect } from "effect";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { privateWrite } from "./config.mjs";
import { io } from "./io.mjs";
import { runCommand } from "./migration-process.mjs";

// The copy reads these two. Every other service can write to them.
const READ_SERVICES = ["db", "object-storage"];

/** The arguments of a Docker Compose command for the old installation. */
export function composeCommand(composeDir) {
  const composeFile = path.join(composeDir, "docker-compose.yml");
  const envFile = path.join(composeDir, ".env");
  if (!existsSync(composeFile))
    throw new Error(
      `Compose file not found at ${composeFile}. Pass --compose-dir or --source-db-url.`,
    );
  return [
    "compose",
    "-f",
    composeFile,
    ...(existsSync(envFile) ? ["--env-file", envFile] : []),
  ];
}

/**
 * The tool stops the old services only when it also ends the old installation.
 * Otherwise the operator stops them, or data that they still write is lost.
 */
export function stopsWriters({
  composeDir,
  sourceDbUrl,
  skipComposeDown,
  writersStopped,
}) {
  if (composeDir && !sourceDbUrl && !skipComposeDown) return true;
  if (!writersStopped)
    throw new Error(
      `This move does not stop the old installation. Stop all its services except the database and the object storage (${READ_SERVICES.join(", ")}), then add --writers-stopped.`,
    );
  return false;
}

/** Stops the writers for the work, and starts the same ones if it fails. */
export const withStoppedWriters = Effect.fnUntraced(
  function* (compose, log, work) {
    const { stdout } = yield* runCommand("docker", [
      ...compose,
      "ps",
      "--services",
      "--status",
      "running",
    ]);
    const writers = stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((name) => name && !READ_SERVICES.includes(name));
    if (writers.length === 0) return yield* work;
    const start = [...compose, "start", ...writers];
    log(
      `Stopping the services that can write: ${writers.join(", ")}. If this tool is interrupted, start them with: docker ${start.join(" ")}`,
    );
    return yield* runCommand("docker", [...compose, "stop", ...writers]).pipe(
      Effect.andThen(work),
      Effect.onError(() =>
        runCommand("docker", start).pipe(
          Effect.match({
            onSuccess: () => log("Started the old services again."),
            onFailure: (error) =>
              log(
                `The old services did not start again: ${error.message}\nStart them with: docker ${start.join(" ")}`,
              ),
          }),
        ),
      ),
    );
  },
);

/** Puts the settings of the target back if the work fails. */
export const withSettingsRestored = Effect.fnUntraced(
  function* (files, log, work) {
    const previous = [];
    for (const file of files)
      previous.push([
        file,
        existsSync(file) ? yield* io(() => readFile(file, "utf8")) : null,
      ]);
    return yield* work.pipe(
      Effect.onError(() =>
        Effect.forEach(
          previous,
          ([file, content]) =>
            content === null
              ? io(() => rm(file, { force: true }))
              : privateWrite(file, content),
          { discard: true },
        ).pipe(
          Effect.match({
            onSuccess: () => log("Restored the earlier settings."),
            onFailure: (error) =>
              log(`The earlier settings were not restored: ${error.message}`),
          }),
        ),
      ),
    );
  },
);

/**
 * Refuses a source that the migrations of this release cannot continue. The
 * restore would fail on it, after a long copy.
 */
export const assertMovableSource = Effect.fnUntraced(function* ({
  repoRoot,
  query,
}) {
  const { BASELINE, completesBaselineHistory } = yield* io(
    () =>
      import(
        pathToFileURL(
          path.join(repoRoot, "server/scripts/database/migration-plan.mjs"),
        ).href
      ),
  );
  const exists = yield* query(
    "select to_regclass('memex_migrations.ledger') is not null",
  );
  const applied = new Map(
    exists.trim() === "t"
      ? JSON.parse(
          yield* query(
            "select coalesce(json_agg(json_build_array(filename, sha256)), '[]') from memex_migrations.ledger",
          ),
        )
      : [],
  );
  if (applied.size === 0)
    return yield* Effect.fail(
      new Error(
        "The old database was migrated before the 2026-11-27 baseline. This tool cannot move it. Build a new database from the migrations and copy the data into it.",
      ),
    );
  if (!applied.has(BASELINE) && !completesBaselineHistory(applied))
    return yield* Effect.fail(
      new Error(
        "The old installation has not finished the migrations of its last release. Update it to that release first, then run this tool again.",
      ),
    );
});
