import { Effect } from "effect";
import type { CommonJson } from "@app/common/features/core/database/database-client-types";
import type { BackendDatabaseClient } from "../../core/database/database";
import { attemptWrite } from "../../core/utils/attempt";
import {
  READ_PAGE_SIZE,
  readAllRowsEffect,
  readPostgrestEffect,
} from "../../core/storage/backend-read-query";
import { SAVE_CONTENT_BULK_IMPORT_SOURCE } from "../../page-interactions/types";
import { V1_IMPORT_COLLECTING } from "../types";
import type {
  MemexV1Import,
  MemexV1ImportItem,
  MemexV1ImportStorageInterface,
} from "./types";

const IMPORT_COLUMNS =
  "id,user_id,overall_status,created_at,updated_at,fetch_started_at,enrichment_finished_at,legacy_firebase_uid:result_payload->>legacyFirebaseUid,support_reference:result_payload->>supportReference,dismissed_at:result_payload->>dismissedAt,hold:result_payload->>hold,collection_starts:result_payload->collectionStarts" as const;

function failedCollection(message: string) {
  const now = new Date().toISOString();
  return {
    overall_status: "failed",
    fetch_status: "failed",
    fetch_error: message,
    fetch_finished_at: now,
    last_error_stage: "fetch",
    last_error_message: message,
  };
}

/** The V1 imports, which are bulk imports with a V1 account. */
export class MemexV1MigrationStorage implements MemexV1ImportStorageInterface {
  constructor(private readonly deps: { db: BackendDatabaseClient }) {}

  private selectImports() {
    return this.deps.db
      .from("content_processing_requests")
      .select(IMPORT_COLUMNS)
      .eq("source", SAVE_CONTENT_BULK_IMPORT_SOURCE)
      .not("result_payload->>legacyFirebaseUid", "is", null);
  }

  loadImport(importId: string): Effect.Effect<MemexV1Import | null, unknown> {
    return readPostgrestEffect((signal) =>
      this.selectImports()
        .eq("id", importId)
        .abortSignal(signal)
        .maybeSingle<MemexV1Import>(),
    );
  }

  loadImportOfUser(
    userId: string,
  ): Effect.Effect<MemexV1Import | null, unknown> {
    return readPostgrestEffect((signal) =>
      this.selectImports()
        .eq("user_id", userId)
        .abortSignal(signal)
        .maybeSingle<MemexV1Import>(),
    );
  }

  isV1AccountLinked(
    legacyFirebaseUid: string,
  ): Effect.Effect<boolean, unknown> {
    return readPostgrestEffect((signal) =>
      this.selectImports()
        .eq("result_payload->>legacyFirebaseUid", legacyFirebaseUid)
        .not("user_id", "is", null)
        .abortSignal(signal)
        .maybeSingle<MemexV1Import>(),
    ).pipe(Effect.map((linked) => linked !== null));
  }

  listItems(importId: string): Effect.Effect<MemexV1ImportItem[], unknown> {
    return readAllRowsEffect(({ afterId, signal }) =>
      this.deps.db
        .from("content_processing_requests")
        .select(
          "id,collection:original_payload->data->migration_source->>collection,source_id:original_payload->data->migration_source->>source_id,content_id:original_payload->data->migration_source->>content_id,v1_copy_error:result_payload->>v1CopyError,missing_images:result_payload->missingImages",
        )
        .eq("parent_request_id", importId)
        .gt("id", afterId)
        .order("id")
        .limit(READ_PAGE_SIZE)
        .abortSignal(signal)
        .overrideTypes<MemexV1ImportItem[], { merge: false }>(),
    );
  }

  listCollectingImports() {
    return readPostgrestEffect((signal) =>
      this.selectImports()
        .eq("overall_status", "running")
        .eq("result_payload->>hold", V1_IMPORT_COLLECTING)
        .abortSignal(signal)
        .overrideTypes<MemexV1Import[], { merge: false }>(),
    ).pipe(
      Effect.map((imports) =>
        imports.map(({ id, updated_at }) => ({ id, updated_at })),
      ),
    );
  }

  returnToCollecting(importId: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const row = yield* readPostgrestEffect((signal) =>
        this.deps.db
          .from("content_processing_requests")
          .select("updated_at,result_payload")
          .eq("id", importId)
          .is("result_payload->>hold", null)
          .abortSignal(signal)
          .maybeSingle(),
      );
      if (!row) return;
      yield* attemptWrite(async () => {
        const { error } = await this.deps.db
          .from("content_processing_requests")
          .update({
            result_payload: {
              ...(row.result_payload as Record<string, CommonJson>),
              hold: V1_IMPORT_COLLECTING,
            },
          })
          .eq("id", importId)
          .eq("updated_at", row.updated_at);
        if (error) throw error;
      });
    });
  }

  failUnstartedCollection(importId: string, message: string) {
    return attemptWrite(async () => {
      const { error } = await this.updateCollecting(importId, message).eq(
        "result_payload->>collectionStarts",
        "0",
      );
      if (error) throw error;
    });
  }

  failUnchangedCollection(
    collection: { id: string; updated_at: string },
    message: string,
  ) {
    return attemptWrite(async () => {
      const { error } = await this.updateCollecting(collection.id, message).eq(
        "updated_at",
        collection.updated_at,
      );
      if (error) throw error;
    });
  }

  private updateCollecting(importId: string, message: string) {
    return this.deps.db
      .from("content_processing_requests")
      .update(failedCollection(message))
      .eq("id", importId)
      .eq("overall_status", "running")
      .eq("result_payload->>hold", V1_IMPORT_COLLECTING);
  }
}
