import { Effect } from "effect";
import type { XSyncConnection, XSyncStorageInterface } from "../storage/types";
import {
  X_SYNC_IMPORT_FEEDS,
  type XSyncImportFeed,
  type XSyncImportFeedState,
  type XSyncImportState,
} from "@app/common/features/x-sync/types";

const MAX_CHANGE_ATTEMPTS = 10;

/**
 * Changes the import state that is stored now. The reader and the import worker
 * change different feeds of it at the same time, so a change that another one
 * overtook starts again from the newer state. `change` gives null to leave it.
 */
export function changeImportState(
  xSync: Pick<XSyncStorageInterface, "getConnection" | "replaceImportState">,
  userId: string,
  change: (connection: XSyncConnection) => XSyncImportState | null,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < MAX_CHANGE_ATTEMPTS; attempt += 1) {
      const connection = yield* xSync.getConnection(userId);
      const importState = connection && change(connection);
      if (!importState) return;
      const isSaved = yield* xSync.replaceImportState({
        userId,
        previous: connection.importState,
        importState,
      });
      if (isSaved) return;
    }
    return yield* Effect.fail(
      new Error("The X import changed too often at the same time. Try again"),
    );
  }).pipe(Effect.uninterruptible);
}

function isUnfinishedImport(state?: XSyncImportFeedState): boolean {
  return state?.status === "queued" || state?.status === "running";
}

export function findUnfinishedImportFeed(
  importState: XSyncImportState | null,
): XSyncImportFeed | undefined {
  return X_SYNC_IMPORT_FEEDS.find((feed) =>
    isUnfinishedImport(importState?.[feed]),
  );
}

export function failUnfinishedImports(
  importState: XSyncImportState,
  errorMessage: string,
): XSyncImportState {
  const failed = { ...importState };
  for (const feed of X_SYNC_IMPORT_FEEDS) {
    const state = importState[feed];
    if (state && isUnfinishedImport(state)) {
      failed[feed] = failImport(state, errorMessage);
    }
  }
  return failed;
}

export function failImport(
  { paginationToken, processedCount }: XSyncImportFeedState,
  errorMessage: string,
): XSyncImportFeedState {
  return {
    status: "failed",
    paginationToken,
    processedCount,
    errorMessage: errorMessage.slice(0, 500),
  };
}

/** Queues feeds. A failed feed goes on from its last saved page. */
export function queueImports(
  importState: XSyncImportState,
  feeds: XSyncImportFeed[],
): XSyncImportState {
  const queued = { ...importState };
  for (const feed of feeds) {
    const state = importState[feed];
    if (isUnfinishedImport(state)) {
      continue;
    }
    queued[feed] =
      state?.status === "failed" && state.paginationToken
        ? {
            status: "queued",
            paginationToken: state.paginationToken,
            processedCount: state.processedCount,
          }
        : { status: "queued", processedCount: 0 };
  }
  return queued;
}
