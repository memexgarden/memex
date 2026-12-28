import type { Effect } from "effect";
import type { CommonJson } from "@app/common/features/core/database/database-client-types";

/** The bulk import of a V1 library. */
export type MemexV1Import = {
  id: string;
  user_id: string | null;
  overall_status: string;
  created_at: string;
  updated_at: string;
  fetch_started_at: string | null;
  enrichment_finished_at: string | null;
  legacy_firebase_uid: string;
  support_reference: string;
  dismissed_at: string | null;
  /** Why no worker may process its items now. */
  hold: string | null;
  collection_starts: CommonJson;
};

/** A page or note that the import queued. */
export type MemexV1ImportItem = {
  id: string;
  collection: string | null;
  source_id: string | null;
  content_id: string | null;
  v1_copy_error: string | null;
  missing_images: CommonJson;
};

export interface MemexV1ImportStorageInterface {
  loadImport(importId: string): Effect.Effect<MemexV1Import | null, unknown>;
  loadImportOfUser(
    userId: string,
  ): Effect.Effect<MemexV1Import | null, unknown>;
  isV1AccountLinked(legacyFirebaseUid: string): Effect.Effect<boolean, unknown>;
  listItems(importId: string): Effect.Effect<MemexV1ImportItem[], unknown>;
  listCollectingImports(): Effect.Effect<
    { id: string; updated_at: string }[],
    unknown
  >;
  /**
   * Holds an import again after a failed handover. Does nothing when someone
   * paused the import, or when it changes during this call.
   */
  returnToCollecting(importId: string): Effect.Effect<void, unknown>;
  /** Ends a collection that no worker began since it was last started. */
  failUnstartedCollection(
    importId: string,
    message: string,
  ): Effect.Effect<void, unknown>;
  /** Ends a collection that did not change since the caller read it. */
  failUnchangedCollection(
    collection: { id: string; updated_at: string },
    message: string,
  ): Effect.Effect<void, unknown>;
}
