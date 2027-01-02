import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";

export function readJsonFile(
  filePath: string,
): Effect.Effect<unknown, unknown> {
  return Effect.gen(function* () {
    const raw = yield* Effect.tryPromise({
      try: (signal) => readFile(filePath, { encoding: "utf8", signal }),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    );
    if (raw === null) return null;
    return yield* Effect.try({
      try: () => JSON.parse(raw) as unknown,
      catch: (error) => error,
    });
  });
}

const isAccessDenied = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "EACCES";

export type ReportUnreadable = (name: string, error: unknown) => void;

export function readOperations(
  stateRoot: string,
  reportUnreadable: ReportUnreadable = () => undefined,
) {
  return Effect.gen(function* () {
    const operationsDirectory = path.join(stateRoot, "operations");
    const unreadable: string[] = [];
    const markUnreadable = (filePath: string, error: unknown) => {
      const name = path.relative(stateRoot, filePath);
      unreadable.push(name);
      reportUnreadable(name, error);
    };
    // A file permission is a warning. It must not make the server unready.
    const readRecord = (filePath: string, restricted: unknown) =>
      Effect.catch(readJsonFile(filePath), (error) => {
        if (!isAccessDenied(error)) return Effect.fail(error);
        markUnreadable(filePath, error);
        return Effect.succeed(restricted);
      });
    const restricted = { state: "unreadable", code: "EACCES" };
    const [lastBackup, lastUpdate, lastRestore, backupCleanupFailure, entries] =
      yield* Effect.all(
        [
          readRecord(path.join(stateRoot, "last-backup.json"), restricted),
          readRecord(path.join(stateRoot, "last-update.json"), restricted),
          readRecord(path.join(stateRoot, "last-restore.json"), restricted),
          readRecord(path.join(stateRoot, "backup-cleanup-failure.json"), null),
          Effect.tryPromise({
            try: () => readdir(operationsDirectory),
            catch: (error) => error,
          }).pipe(
            Effect.catch((error) =>
              Effect.sync((): string[] => {
                const isMissing =
                  error instanceof Error &&
                  "code" in error &&
                  error.code === "ENOENT";
                if (!isMissing) markUnreadable(operationsDirectory, error);
                return [];
              }),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
    const pending = entries.filter((entry) => entry.endsWith(".json")).sort();
    const failedOperations = entries.filter((entry) =>
      entry.endsWith(".failed"),
    );
    const allFailures = yield* Effect.all(
      failedOperations.map((operation) =>
        Effect.map(
          readRecord(
            path.join(operationsDirectory, `${operation.slice(0, -7)}.error`),
            null,
          ),
          (value) => {
            const error = value as {
              error?: unknown;
              failedAt?: unknown;
            } | null;
            return {
              operation,
              error: typeof error?.error === "string" ? error.error : null,
              failedAt:
                typeof error?.failedAt === "string" ? error.failedAt : null,
            };
          },
        ),
      ),
      { concurrency: "unbounded" },
    );

    const failures = allFailures
      .sort((left, right) =>
        (right.failedAt ?? "").localeCompare(left.failedAt ?? ""),
      )
      .slice(0, 10);

    return {
      lastBackup: lastBackup as Record<string, unknown> | null,
      lastUpdate: lastUpdate as Record<string, unknown> | null,
      lastRestore: lastRestore as Record<string, unknown> | null,
      backupCleanupFailure: backupCleanupFailure as {
        failedAt: string;
        error: string;
      } | null,
      pending,
      failures,
      unreadable: unreadable.sort(),
    };
  });
}
