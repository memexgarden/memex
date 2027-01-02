import type { Effect } from "effect";
import type { SaveContentPendingRequest } from "@app/common/features/page-interactions/handlers/types";

export type SaveContentBulkImportItemOutcome = {
  /** False when the item is finished or in progress. */
  started: boolean;
  failed: boolean;
  /** Queued again, because the request it waits for is still saving. */
  pending?: SaveContentPendingRequest;
};

export interface SaveContentBulkImportWorkerServiceInterface {
  /** Fails with `SaveFunctionUnavailableError` when a later try can work. */
  saveItem(input: {
    itemRequestId: string;
    resume: boolean;
  }): Effect.Effect<SaveContentBulkImportItemOutcome, Error>;
}

export class SaveFunctionUnavailableError extends Error {
  readonly name = "SaveFunctionUnavailableError";
}
