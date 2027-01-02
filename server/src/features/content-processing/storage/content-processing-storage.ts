import { Effect } from "effect";
import type { BackendDatabaseClient } from "../../core/database/database";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import {
  READ_PAGE_SIZE,
  readAllRowsEffect,
} from "../../core/storage/backend-read-query";
import { IMPORT_ITEM_SOURCE } from "../types";
import {
  listSavedSources,
  listSourceSaves,
  quote,
  sameItemType,
} from "./source-saves-storage";
import type {
  ContentProcessingRequestUpdate,
  ContentProcessingLockedUpdate,
  ContentProcessingRequestInsert,
  ContentProcessingPayloadIdentity,
  ContentProcessingRequestRow,
  ContentProcessingRetryCandidateRow,
  ActiveContentProcessingRequestForEntityRow,
  ContentProcessingStageAttemptsColumn,
  ContentProcessingWaitStatusRow,
  ContentProcessingIndexingWaitStatusRow,
  ContentProcessingStorageInterface,
  InterruptedContentProcessingRequestRow,
} from "./types";

const INTERRUPTED_REQUEST_PAGE_SIZE = 500;

export class ContentProcessingStorage implements ContentProcessingStorageInterface {
  constructor(private readonly deps: { db: BackendDatabaseClient }) {}

  async loadMigrationSourceUserId(params: {
    runId: string;
    destinationUserId: string;
  }): Promise<string | null> {
    const { data, error } = await this.deps.db
      .from("user_data_migration_runs")
      .select("legacy_firebase_uid")
      .eq("id", params.runId)
      .eq("destination_user_id", params.destinationUserId)
      .maybeSingle();
    if (error) throw error;
    return data?.legacy_firebase_uid ?? null;
  }

  async updateLockedRequest(
    params: ContentProcessingLockedUpdate,
  ): Promise<boolean> {
    const { data, error } = await this.deps.db.rpc(
      "memex_update_content_processing_request",
      {
        p_request_id: params.requestId,
        p_patch: params.patch,
        p_result_patch: params.resultPatch,
        p_ai_connection_unavailable: params.aiConnectionUnavailable,
        p_keep_failed_status: params.keepFailedStatus,
        p_reconcile: params.reconcile,
      },
    );
    if (error) throw error;
    return data;
  }

  async loadIndexingWaitStatus(
    requestId: string,
  ): Promise<ContentProcessingIndexingWaitStatusRow | null> {
    const { data, error } = await this.deps.db
      .from("content_processing_requests")
      .select(
        "id, current_stage, overall_status, fetch_status, enrichment_status, indexing_status, auto_tagging_status, indexing_started_at, last_error_message, indexing_checkpoint:result_payload->indexingCheckpoint",
      )
      .eq("id", requestId)
      .maybeSingle();

    if (error) throw error;
    return data;
  }

  async insertRequest(
    request: ContentProcessingRequestInsert,
  ): Promise<{ id: string }> {
    const { data, error } = await this.deps.db
      .from("content_processing_requests")
      .insert(request)
      .select("id")
      .single();

    if (error) {
      throw error;
    }

    return data;
  }

  async findFailedRetryCandidate(params: {
    source: string;
    userId: string | null;
    identity: ContentProcessingPayloadIdentity | null;
    originalPayloadHash: string;
  }): Promise<ContentProcessingRetryCandidateRow | null> {
    let query = this.deps.db
      .from("content_processing_requests")
      .select("id, fetch_attempts")
      .eq("source", params.source)
      .eq("overall_status", "failed")
      .eq("current_stage", "fetch")
      .eq("fetch_status", "failed")
      .eq("last_error_stage", "fetch")
      .is("parent_request_id", null)
      .order("created_at", { ascending: false })
      .limit(1);
    // Both lookups keep `original_payload_hash is not null`, the condition
    // of the partial index on failed requests, so the save hot path reads
    // only this user's failed requests.
    const identity = params.identity;
    if (identity == null) {
      query = query.eq("original_payload_hash", params.originalPayloadHash);
    } else {
      query = query
        .not("original_payload_hash", "is", null)
        .eq(`original_payload->data->>${identity.field}`, identity.value);
      query =
        identity.type == null
          ? query.is("original_payload->data->>type", null)
          : query.eq("original_payload->data->>type", identity.type);
    }

    query =
      params.userId == null
        ? query.is("user_id", null)
        : query.eq("user_id", params.userId);

    const { data, error } = await query.maybeSingle();
    if (error) {
      throw error;
    }

    return data;
  }

  listSourceSaves(
    params: Parameters<ContentProcessingStorageInterface["listSourceSaves"]>[0],
  ) {
    return listSourceSaves(this.deps.db, params);
  }

  listSavedSources(
    params: Parameters<
      ContentProcessingStorageInterface["listSavedSources"]
    >[0],
  ) {
    return listSavedSources(this.deps.db, params);
  }

  findSaveCandidate({
    retrySource,
    sources,
    userId,
    identity: { type, field, value },
  }: Parameters<ContentProcessingStorageInterface["findSaveCandidate"]>[0]) {
    const { db } = this.deps;
    return Effect.gen(function* () {
      const source = retrySource.replace(/["\\]/g, "\\$&");
      // Part of each group: some gateways read only one `or` of a request.
      const sameType = sameItemType({ type, field });
      const open = `and(overall_status.in.(queued,running),fetch_status.in.(pending,running),${sameType})`;
      const failed = `and(source.eq."${source}",overall_status.eq.failed,current_stage.eq.fetch,fetch_status.eq.failed,last_error_stage.eq.fetch,parent_request_id.is.null,original_payload_hash.not.is.null,${sameType})`;
      // Newest first within each group. A newer failure must never hide
      // an older active save, even if PostgREST caps the result page.
      const query = () =>
        db
          .from("content_processing_requests")
          .select("id, fetch_attempts, fetch_started_at, overall_status", {
            count: "exact",
          })
          .in("source", sources)
          .eq("user_id", userId)
          .eq(`original_payload->data->>${field}`, value)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false });
      const findUnfinishedSave = (signal: AbortSignal) =>
        query().or(open).limit(1).abortSignal(signal).maybeSingle();
      const { data, error, count } = yield* attempt((signal) =>
        query().or(`${open},${failed}`).abortSignal(signal),
      );
      if (error) return yield* Effect.fail(error);
      const active = data.find((row) => row.overall_status !== "failed");
      if (active) return active;
      if (count !== null && count > data.length) {
        const remaining = yield* attempt(findUnfinishedSave);
        if (remaining.error) return yield* Effect.fail(remaining.error);
        if (remaining.data) return remaining.data;
      }
      return data[0] ?? null;
    });
  }

  async updateRequest(
    requestId: string,
    patch: ContentProcessingRequestUpdate,
  ): Promise<void> {
    const { error } = await this.deps.db
      .from("content_processing_requests")
      .update(patch)
      .eq("id", requestId);

    if (error) {
      throw error;
    }
  }

  private selectOpenSaves(excludedSources: string[]) {
    return (
      this.deps.db
        .from("content_processing_requests")
        .select("id, updated_at, fetch_attempts")
        .eq("overall_status", "running")
        .not("source", "in", `(${excludedSources.join(",")})`)
        .not("source", "like", "memex-v1-%")
        // The bulk import runner fetches its own unfinished items again, and the
        // processing queue does all work between the fetch and the tagging.
        .or(
          "and(source.neq.save-content-bulk-import-item,fetch_status.in.(pending,running)),and(enrichment_status.not.in.(pending,running),indexing_status.not.in.(pending,running),fetch_status.not.in.(pending,running))",
        )
    );
  }

  findWaitingRequest({
    lane,
    excludedSources,
    excludedRequestIds,
    excludedContentEntityIds,
    excludedUserIds,
    taggingUpdatedSince,
  }: Parameters<ContentProcessingStorageInterface["findWaitingRequest"]>[0]) {
    return attempt(async (signal) => {
      let query = this.deps.db
        .from("content_processing_requests")
        .select("id, content_entity_id, parent_request_id")
        // A `queued` row whose fetch ended is on hold.
        .eq("overall_status", "running")
        .in("fetch_status", ["completed", "skipped"])
        // The PDF ingestion tags a PDF after it read the pages.
        .or(
          `enrichment_status.in.(pending,running),indexing_status.in.(pending,running),and(auto_tagging_status.in.(pending,running),content_type.neq.pdf,updated_at.gte.${taggingUpdatedSince})`,
        )
        .not("source", "in", `(${excludedSources.join(",")})`)
        .not("source", "like", "memex-v1-%");
      if (excludedRequestIds.length > 0) {
        query = query.not("id", "in", `(${excludedRequestIds.join(",")})`);
      }
      // `not in` drops rows without a value.
      if (excludedContentEntityIds.length > 0) {
        query = query.or(
          `content_entity_id.is.null,content_entity_id.not.in.(${excludedContentEntityIds.join(",")})`,
        );
      }
      if (excludedUserIds.length > 0) {
        query = query.or(
          `user_id.is.null,user_id.not.in.(${excludedUserIds.join(",")})`,
        );
      }
      if (lane.kind === "saves") {
        query = query.or(
          `source.neq.${IMPORT_ITEM_SOURCE},parent_request_id.is.null`,
        );
      } else {
        query = query
          .eq("source", IMPORT_ITEM_SOURCE)
          .not("parent_request_id", "is", null)
          .order("parent_request_id", { ascending: true });
        if (lane.afterImportId) {
          query = query.gt("parent_request_id", lane.afterImportId);
        }
      }
      const { data, error } = await query
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(1)
        .abortSignal(signal)
        .maybeSingle();
      if (error) throw error;
      return data;
    });
  }

  listOldRequests(params: {
    updatedBefore: string;
    excludedSources: string[];
    limit: number;
  }): Effect.Effect<string[], unknown> {
    return attempt(async (signal) => {
      const { data, error } = await this.selectOpenSaves(params.excludedSources)
        .lt("updated_at", params.updatedBefore)
        .order("updated_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(params.limit)
        .abortSignal(signal);
      if (error) throw error;
      return data.map(({ id }) => id);
    });
  }

  hasNewerSave({
    request,
    identity,
    excludedSources,
  }: Parameters<ContentProcessingStorageInterface["hasNewerSave"]>[0]) {
    const sameItem = [
      ...(request.content_entity_id
        ? [`content_entity_id.eq.${request.content_entity_id}`]
        : []),
      ...(identity
        ? [
            `and(original_payload->data->>${identity.field}.eq.${quote(identity.value)},original_payload->data->>type.${identity.type === null ? "is.null" : `eq.${quote(identity.type)}`})`,
          ]
        : []),
    ];
    const { user_id: userId } = request;
    if (!userId || sameItem.length === 0) return Effect.succeed(false);
    return attempt(async (signal) => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .select("id")
        .eq("user_id", userId)
        .gt("created_at", request.created_at)
        .in("overall_status", ["queued", "running", "completed"])
        .not("source", "in", `(${excludedSources.join(",")})`)
        .or(sameItem.join(","))
        .limit(1)
        .abortSignal(signal);
      if (error) throw error;
      return data.length > 0;
    });
  }

  listInterruptedRequests(params: {
    updatedSince: string;
    excludedSources: string[];
  }): Effect.Effect<InterruptedContentProcessingRequestRow[], unknown> {
    return Effect.tryPromise({
      try: async (signal) => {
        const requests: InterruptedContentProcessingRequestRow[] = [];
        for (let from = 0; ; from += INTERRUPTED_REQUEST_PAGE_SIZE) {
          const { data, error } = await this.selectOpenSaves(
            params.excludedSources,
          )
            // The queue does the tagging too, and waits when credits are missing.
            .or(
              "fetch_status.in.(pending,running),auto_tagging_status.not.in.(pending,running),content_type.is.null,content_type.eq.pdf",
            )
            .gte("updated_at", params.updatedSince)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, from + INTERRUPTED_REQUEST_PAGE_SIZE - 1)
            .abortSignal(signal);
          if (error) throw error;
          requests.push(...data);
          if (data.length < INTERRUPTED_REQUEST_PAGE_SIZE) return requests;
        }
      },
      catch: (error) => error,
    });
  }

  loadImportSize(importRequestId: string) {
    return attempt(async (signal) => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .select(
          "total:result_payload->totalItems, queued:result_payload->queuedItems, hold:result_payload->>hold",
        )
        .eq("id", importRequestId)
        .abortSignal(signal)
        .single();
      if (error) throw error;
      return {
        total: Number(data.total),
        queued: Number(data.queued),
        isHeld: data.hold !== null,
      };
    });
  }

  async updateRequestIfUnchanged(params: {
    requestId: string;
    updatedAt: string;
    patch: ContentProcessingRequestUpdate;
  }): Promise<boolean> {
    const { data, error } = await this.deps.db
      .from("content_processing_requests")
      .update(params.patch)
      .eq("id", params.requestId)
      .eq("updated_at", params.updatedAt)
      .select("id")
      .maybeSingle();

    if (error) throw error;
    return Boolean(data);
  }

  restartFetch({
    requestId,
    fetchStatus,
    fetchAttempts,
    patch,
  }: Parameters<ContentProcessingStorageInterface["restartFetch"]>[0]) {
    return attemptWrite(async () => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .update(patch)
        .eq("id", requestId)
        .eq("overall_status", fetchStatus)
        .eq("current_stage", "fetch")
        .eq("fetch_status", fetchStatus === "queued" ? "pending" : fetchStatus)
        .filter(
          "last_error_stage",
          fetchStatus === "failed" ? "eq" : "is",
          fetchStatus === "failed" ? "fetch" : null,
        )
        .eq("fetch_attempts", fetchAttempts)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return data;
    });
  }

  loadSaveTags(requestId: string) {
    return attempt(async (signal) => {
      const { data, error } = await this.deps.db
        .from("content_processing_requests")
        .select(
          "updated_at, tags:original_payload->tags, tag_ids:original_payload->tag_ids",
        )
        .eq("id", requestId)
        .abortSignal(signal)
        .maybeSingle();
      if (error) throw error;
      return data;
    });
  }

  async loadRequest(
    requestId: string,
  ): Promise<ContentProcessingRequestRow | null> {
    const { data, error } = await this.deps.db
      .from("content_processing_requests")
      .select("*")
      .eq("id", requestId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return data;
  }

  findActiveRequestForContentEntity(params: {
    contentEntityId: string;
    excludeRequestId?: string;
    ignoreWaitingImports?: boolean;
    onlyOpenEnrichment?: boolean;
  }): Effect.Effect<
    ActiveContentProcessingRequestForEntityRow | null,
    unknown
  > {
    return attempt(async (signal) => {
      let query = this.deps.db
        .from("content_processing_requests")
        .select("id, current_stage, overall_status, source")
        .eq("content_entity_id", params.contentEntityId)
        .in("overall_status", ["queued", "running"])
        .or(
          params.onlyOpenEnrichment
            ? "enrichment_status.in.(pending,running)"
            : "enrichment_status.in.(pending,running),indexing_status.in.(pending,running)",
        )
        .order("created_at", { ascending: false })
        .limit(1);

      if (params.excludeRequestId) {
        query = query.neq("id", params.excludeRequestId);
      }
      if (params.ignoreWaitingImports) {
        query = query
          .eq("overall_status", "running")
          .or(
            `source.neq.${IMPORT_ITEM_SOURCE},enrichment_status.eq.running,indexing_status.eq.running`,
          );
      }

      const { data, error } = await query.abortSignal(signal).maybeSingle();
      if (error) {
        throw error;
      }

      return data;
    });
  }

  loadStageAttempts(
    requestId: string,
    column: ContentProcessingStageAttemptsColumn,
  ): Effect.Effect<number | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { data, error } = yield* attempt((signal) =>
        this.deps.db
          .from("content_processing_requests")
          .select(column)
          .eq("id", requestId)
          .abortSignal(signal)
          .maybeSingle(),
      );
      if (error) return yield* Effect.fail(error);
      return data && (data as Record<typeof column, number>)[column];
    });
  }

  updateRequestIfAttemptsUnchanged(params: {
    requestId: string;
    column: ContentProcessingStageAttemptsColumn;
    attempts: number;
    patch: ContentProcessingRequestUpdate;
  }): Effect.Effect<boolean, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { data, error } = yield* attemptWrite(() =>
        this.deps.db
          .from("content_processing_requests")
          .update(params.patch)
          .eq("id", params.requestId)
          .eq(params.column, params.attempts)
          .select("id")
          .maybeSingle(),
      );
      if (error) return yield* Effect.fail(error);
      return Boolean(data);
    });
  }

  async loadWaitStatus(
    requestId: string,
  ): Promise<ContentProcessingWaitStatusRow | null> {
    const { data, error } = await this.deps.db
      .rpc("get_content_processing_wait_status", {
        p_request_id: requestId,
      })
      .maybeSingle();

    if (error) {
      throw error;
    }

    return data;
  }
}
