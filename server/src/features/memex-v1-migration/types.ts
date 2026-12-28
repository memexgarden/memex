export const MEMEX_V1_FIREBASE_PROJECT_ID = "worldbrain-1057";

/** The hold of a bulk import whose items a worker still reads from V1. */
export const V1_IMPORT_COLLECTING = "collecting";

/** Items of one V1 import that are saved at a time. The users share 100. */
export const V1_IMPORT_ITEM_CONCURRENCY = 25;

/** How many users' runs one process imports at the same time. */
export const MAX_CONCURRENT_MIGRATION_RUNS = 5;

export interface MigrationWorkerResponse {
  status: number;
  body: unknown;
}

export interface MemexV1StoredWebHtmlServiceInterface {
  readStoredWebHtml(
    legacyFirebaseUid: string,
    sourceId: string,
  ): Promise<string | null>;
}
