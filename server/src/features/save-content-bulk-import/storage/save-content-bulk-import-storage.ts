import { Effect } from "effect";
import type { BackendDatabaseClient } from "../../core/database/database";
import type { CommonJson } from "@app/common/features/core/database/database-client-types";
import { SAVE_SOURCE } from "../../content-processing/types";
import {
  READ_PAGE_SIZE,
  readAllRowsEffect,
  readPostgrestEffect,
} from "../../core/storage/backend-read-query";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import { mapMutationsWithConcurrencyEffect } from "../../core/utils/map-with-concurrency";
import {
  SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
} from "../../page-interactions/types";

const PAGE_SIZE = 1000;
const REQUEUE_CONCURRENCY = 25;

export interface SaveContentBulkImportStorageInterface {
  /**
   * The imports with an unfinished item that changed since the given time,
   * without the held ones.
   */
  listUnfinishedImports(updatedSince: string): Effect.Effect<string[], unknown>;
  /**
   * The unfinished items of one import, oldest first. Those that wait for
   * another item come last.
   */
  listUnfinishedItems(
    parentRequestId: string,
  ): Effect.Effect<string[], unknown>;
  loadSettings(
    parentRequestId: string,
  ): Effect.Effect<SaveContentBulkImportSettings, unknown>;
  /** Queues the failed items again. Gives their number. */
  requeueFailedItems(parentRequestId: string): Effect.Effect<number, unknown>;
  /**
   * The unfinished items that did not change since then, oldest first. A held
   * import and its items stay as they are.
   */
  listOldItems(
    params: OldRowsQuery,
  ): Effect.Effect<
    Pick<UnfinishedItemRow, "id" | "parent_request_id">[],
    unknown
  >;
  /** The unfinished imports that did not change since then, oldest first. */
  listOldImports(params: OldRowsQuery): Effect.Effect<string[], unknown>;
}

type SaveContentBulkImportSettings = {
  /** Null for an import that a worker may process. */
  hold: string | null;
  /** Items in progress at one time, when the import has a limit of its own. */
  itemConcurrency: number | null;
};

type OldRowsQuery = {
  updatedBefore: string;
  limit: number;
};

const OLD_ITEM_COLUMNS = "id,parent_request_id,updated_at";

type OldItemRow = {
  id: string;
  parent_request_id: string | null;
  updated_at: string;
};

type UnfinishedItemRow = {
  id: string;
  created_at: string;
  parent_request_id: string | null;
  waits_for: string | null;
};

export class SaveContentBulkImportStorage implements SaveContentBulkImportStorageInterface {
  constructor(private readonly deps: { db: BackendDatabaseClient }) {}

  listUnfinishedImports(
    updatedSince: string,
  ): Effect.Effect<string[], unknown> {
    return readAllRowsEffect(({ afterId, signal }) =>
      this.deps.db
        .from("content_processing_requests")
        .select(
          "id,parent_request_id,import:parent_request_id!inner(id)" as const,
        )
        .eq("source", SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE)
        .in("overall_status", ["queued", "running"])
        .in("fetch_status", ["pending", "running"])
        .gte("updated_at", updatedSince)
        .is("import.result_payload->>hold", null)
        .gt("id", afterId)
        .order("id")
        .limit(READ_PAGE_SIZE)
        .abortSignal(signal),
    ).pipe(
      Effect.map((rows) => [
        ...new Set(rows.flatMap((row) => row.parent_request_id ?? [])),
      ]),
    );
  }

  listUnfinishedItems(
    parentRequestId: string,
  ): Effect.Effect<string[], unknown> {
    return this.listUnfinishedRows(parentRequestId).pipe(
      Effect.map((rows) =>
        rows
          .toSorted(
            (left, right) =>
              Number(left.waits_for !== null) -
                Number(right.waits_for !== null) ||
              left.created_at.localeCompare(right.created_at),
          )
          .map((row) => row.id),
      ),
    );
  }

  loadSettings(parentRequestId: string) {
    return attempt(async (signal) => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .select(
          "hold:result_payload->>hold, item_concurrency:result_payload->itemConcurrency",
        )
        .eq("id", parentRequestId)
        .abortSignal(signal)
        .single();
      if (error) throw error;
      const { hold, item_concurrency: itemConcurrency } = data;
      return {
        hold,
        itemConcurrency:
          typeof itemConcurrency === "number" ? itemConcurrency : null,
      };
    });
  }

  requeueFailedItems(parentRequestId: string): Effect.Effect<number, unknown> {
    return Effect.gen({ self: this }, function* () {
      const failed = yield* this.listFailedItems(parentRequestId);
      const requeued = yield* mapMutationsWithConcurrencyEffect({
        items: failed,
        concurrency: REQUEUE_CONCURRENCY,
        mapper: (item) => this.requeueFailedItem(parentRequestId, item),
      });
      return requeued.filter(Boolean).length;
    });
  }

  /** The user can retry or delete a failed item, so the read can be old. */
  private requeueFailedItem(
    parentRequestId: string,
    item: { id: string; fetch_attempts: number; result_payload: CommonJson },
  ): Effect.Effect<boolean, unknown> {
    return attemptWrite(async () => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .update({
          source: SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
          parent_request_id: parentRequestId,
          result_payload: {
            ...(item.result_payload as Record<string, CommonJson>),
            earlierTries: item.fetch_attempts,
          },
          overall_status: "queued",
          fetch_status: "pending",
          fetch_error: null,
          fetch_started_at: null,
          fetch_finished_at: null,
          last_error_stage: null,
          last_error_message: null,
        })
        .eq("id", item.id)
        .eq("overall_status", "failed")
        .eq("fetch_attempts", item.fetch_attempts)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return data !== null;
    });
  }

  private listFailedItems(parentRequestId: string) {
    return Effect.gen({ self: this }, function* () {
      const { data: owner, error } = yield* attempt((signal) =>
        this.deps.db
          .from("content_processing_requests")
          .select("user_id")
          .eq("id", parentRequestId)
          .abortSignal(signal)
          .single(),
      );
      if (error) return yield* Effect.fail(error);
      const { user_id: userId } = owner;
      if (!userId) return [];
      return yield* readAllRowsEffect(({ afterId, signal }) =>
        this.deps.db
          .from("content_processing_requests")
          .select("id,fetch_attempts,result_payload")
          .eq("user_id", userId)
          .eq("source", SAVE_SOURCE)
          .is("parent_request_id", null)
          .eq("overall_status", "failed")
          .eq("current_stage", "fetch")
          .eq("fetch_status", "failed")
          .eq("last_error_stage", "fetch")
          .eq("result_payload->>importRequestId", parentRequestId)
          .gt("id", afterId)
          .order("id")
          .limit(READ_PAGE_SIZE)
          .abortSignal(signal),
      );
    });
  }

  listOldItems({ updatedBefore, limit }: OldRowsQuery) {
    const select = <Columns extends string>(columns: Columns) =>
      this.deps.db
        .from("content_processing_requests")
        .select(columns)
        .eq("source", SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE)
        .in("overall_status", ["queued", "running"])
        .in("fetch_status", ["pending", "running"])
        .lt("updated_at", updatedBefore)
        .order("updated_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(limit);
    return Effect.all(
      [
        readPostgrestEffect((signal) =>
          select(OLD_ITEM_COLUMNS)
            .is("parent_request_id", null)
            .abortSignal(signal)
            .overrideTypes<OldItemRow[], { merge: false }>(),
        ),
        readPostgrestEffect((signal) =>
          select(`${OLD_ITEM_COLUMNS},import:parent_request_id!inner(id)`)
            .is("import.result_payload->>hold", null)
            .abortSignal(signal)
            .overrideTypes<OldItemRow[], { merge: false }>(),
        ),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map((lists) =>
        lists
          .flat()
          .toSorted((left, right) =>
            left.updated_at.localeCompare(right.updated_at),
          )
          .slice(0, limit),
      ),
    );
  }

  listOldImports({
    updatedBefore,
    limit,
  }: OldRowsQuery): Effect.Effect<string[], unknown> {
    return readPostgrestEffect((signal) =>
      this.deps.db
        .from("content_processing_requests")
        .select("id")
        .eq("source", SAVE_CONTENT_BULK_IMPORT_SOURCE)
        .in("overall_status", ["queued", "running"])
        .is("result_payload->>hold", null)
        .lt("updated_at", updatedBefore)
        .order("updated_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(limit)
        .abortSignal(signal),
    ).pipe(Effect.map((rows) => rows.map(({ id }) => id)));
  }

  // An item whose fetch ended is finished for its import. The save pipeline
  // owns the stages after it.
  private listUnfinishedRows(
    parentRequestId: string,
  ): Effect.Effect<UnfinishedItemRow[], unknown> {
    return Effect.tryPromise({
      try: async (signal) => {
        const rows: UnfinishedItemRow[] = [];
        while (true) {
          let query = this.deps.db
            .from("content_processing_requests")
            .select(
              "id,created_at,parent_request_id,waits_for:original_payload->afterRequest->>requestId",
            )
            .eq("parent_request_id", parentRequestId)
            .eq("source", SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE)
            .in("overall_status", ["queued", "running"])
            .in("fetch_status", ["pending", "running"]);
          // Items finish while the pages load, so an offset would skip rows.
          const lastId = rows.at(-1)?.id;
          if (lastId) query = query.gt("id", lastId);
          const { data, error } = await query
            .order("id", { ascending: true })
            .limit(PAGE_SIZE)
            .abortSignal(signal);
          if (error) throw error;
          rows.push(...data);
          if (data.length < PAGE_SIZE) return rows;
        }
      },
      catch: (error) => error,
    });
  }
}
