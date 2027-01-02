import {
  describeRefusal,
  hashContentProcessingPayload,
  storeSavePayload,
} from "./save-payload";
import { Effect } from "effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import {
  getContentProcessingOwnershipKey,
  type ContentProcessingOwnershipDeps,
} from "../../core/utils/content-processing-ownership";
import { isPageByUrl } from "../storage/source-saves-storage";
import { MAX_SHARE_ROUNDS, mergeSaveTags } from "./merge-save-tags";
import { nowIso, toCommonJson } from "./processing-requests-helpers";
import type {
  ContentProcessingPayloadIdentity,
  ContentProcessingRequestRow,
  ContentProcessingRetryCandidateRow,
} from "../storage/types";
import {
  IMPORT_ITEM_SOURCE,
  SAVE_SOURCE,
  type ContentProcessingStorageDeps,
  type ContentProcessingStage,
  type ContentProcessingOverallStatus,
  type ClaimedSaveRequest,
  type SaveRequestClaim,
  type SaveRequestTurn,
  type SaveTags,
} from "../types";

/** Nothing tags a selector, so its request must not wait for that stage. */
function isSelectorRequest(params: {
  contentType?: string | null;
  payload: unknown;
}): boolean {
  const contentType =
    params.contentType ?? getPayloadData(params.payload)?.type;
  return contentType === "selector";
}

function getPayloadData(payload: unknown): Record<string, unknown> | null {
  const data =
    payload != null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as { data?: unknown }).data
      : null;
  return data != null && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null;
}

type CreateContentProcessingRequestParams = {
  deps: ContentProcessingStorageDeps & Pick<FunctionHandlerDeps, "userId">;
  payload: unknown;
  source?: string;
  parentRequestId?: string | null;
  userId?: string | null;
  contentEntityId?: string | null;
  contentType?: string | null;
  status?: ContentProcessingOverallStatus;
  currentStage?: ContentProcessingStage | "completed";
  resultPayload?: Record<string, unknown>;
  skipAutoTagging?: boolean;
  skipAutoTaggingReason?: string;
  retryFailedMatchingPayload?: boolean;
  migration?: {
    runId: string;
    itemId: string;
    itemKind: string;
  };
};

type NewRequest = ReturnType<typeof describeRequest> & {
  originalPayloadHash: string;
};

function describeRequest(params: CreateContentProcessingRequestParams) {
  const contentTypeSkipsAutoTagging = isSelectorRequest(params);
  const shouldSkipAutoTagging =
    contentTypeSkipsAutoTagging || params.skipAutoTagging === true;
  const autoTaggingSkipReason =
    params.skipAutoTaggingReason ??
    (contentTypeSkipsAutoTagging
      ? "selector-content"
      : "request-created-with-auto-tagging-skipped");
  return {
    deps: params.deps,
    payload: params.payload,
    source: params.source ?? SAVE_SOURCE,
    userId:
      params.userId !== undefined
        ? params.userId
        : (params.deps.userId ?? null),
    status: params.status ?? "running",
    parentRequestId: params.parentRequestId ?? null,
    contentEntityId: params.contentEntityId ?? null,
    contentType: params.contentType ?? null,
    currentStage: params.currentStage ?? ("fetch" as const),
    migration: params.migration,
    shouldSkipAutoTagging,
    resultPayload: {
      ...(params.resultPayload ?? {}),
      ...(shouldSkipAutoTagging
        ? { autoTagging: { skipped: true, reason: autoTaggingSkipReason } }
        : {}),
    },
  };
}

function startFetch(status: ContentProcessingOverallStatus, attempts: number) {
  return status === "queued"
    ? {
        overall_status: status,
        fetch_status: "pending",
        // The import counts the try when it starts the item.
        fetch_attempts: attempts,
        fetch_started_at: null,
      }
    : {
        overall_status: status,
        fetch_status: "running",
        fetch_attempts: attempts + 1,
        fetch_started_at: nowIso(),
      };
}

function prepareRequest(
  params: CreateContentProcessingRequestParams,
): Effect.Effect<NewRequest, unknown> {
  const request = describeRequest(params);
  return Effect.map(
    attempt(() => hashContentProcessingPayload(request)),
    (originalPayloadHash) => ({ ...request, originalPayloadHash }),
  );
}

function createRequest(
  params: CreateContentProcessingRequestParams,
): Effect.Effect<{ id: string; retried?: boolean }, unknown> {
  return Effect.gen(function* () {
    const request = yield* prepareRequest(params);
    if (params.retryFailedMatchingPayload) {
      const failed = yield* findFailedRequest(request);
      // Null when another save of this item restarted the request first.
      const restarted =
        failed && (yield* restartWithPayload(request, failed, "failed"));
      if (restarted) return { ...restarted, retried: true };
    }
    return yield* insertRequest(request);
  });
}

function insertRequest(
  request: NewRequest,
  refusal?: string,
): Effect.Effect<{ id: string }, unknown> {
  const { deps, migration } = request;
  return attemptWrite(() =>
    deps.storage.contentProcessing.insertRequest({
      ...(migration
        ? {
            migration_run_id: migration.runId,
            migration_item_id: migration.itemId,
            migration_item_kind: migration.itemKind,
          }
        : {}),
      parent_request_id: request.parentRequestId,
      source: request.source,
      user_id: request.userId,
      content_entity_id: request.contentEntityId,
      content_type: request.contentType,
      original_payload: toCommonJson(request.payload),
      original_payload_hash: request.originalPayloadHash,
      result_payload: toCommonJson(request.resultPayload),
      current_stage: request.currentStage,
      ...startFetch(request.status, 0),
      ...(refusal
        ? {
            ...describeRefusal(refusal),
          }
        : {}),
      ...(request.shouldSkipAutoTagging
        ? {
            auto_tagging_status: "skipped",
            auto_tagging_finished_at: nowIso(),
          }
        : {}),
    }),
  );
}

/** The Promise form for the workflow contract. */
export function createContentProcessingRequest(
  params: CreateContentProcessingRequestParams,
): Promise<{ id: string; retried?: boolean }> {
  return runBoundaryEffect(createRequest(params));
}

function findFailedRequest(
  request: NewRequest,
): Effect.Effect<ContentProcessingRetryCandidateRow | null, unknown> {
  return attempt(() =>
    request.deps.storage.contentProcessing.findFailedRetryCandidate({
      source: request.source,
      userId: request.userId,
      identity: getContentProcessingPayloadIdentity(request.payload),
      originalPayloadHash: request.originalPayloadHash,
    }),
  );
}

/** Starts the request again with the source, import and payload of this try. */
function restartWithPayload(
  request: NewRequest,
  existing: ContentProcessingRetryCandidateRow,
  fetchStatus: "queued" | "failed" | "running",
): Effect.Effect<{ id: string } | null, unknown> {
  return restartContentProcessingRequest({
    ...request,
    resultPayload:
      request.status === "queued"
        ? { ...request.resultPayload, earlierTries: existing.fetch_attempts }
        : request.resultPayload,
    requestId: existing.id,
    fetchStatus,
    fetchAttempts: existing.fetch_attempts,
    originalPayload: {
      payload: request.payload,
      hash: request.originalPayloadHash,
    },
  });
}

// A save marks its request as live just after it stored it.
const SETTLE_MS = 10_000;

type SaveRequestParams = Pick<
  CreateContentProcessingRequestParams,
  "payload" | "source"
> & {
  deps: CreateContentProcessingRequestParams["deps"] &
    ContentProcessingOwnershipDeps;
  isContained?: boolean;
};

/**
 * The one request of an item from its first try until it is saved: each new
 * try updates it. A try that a stopped process left behind gives its request to
 * this one.
 */
export function createSaveRequestTurn(
  params: SaveRequestParams,
): SaveRequestTurn {
  const { payload, source, userId } = describeRequest(params);
  const identity = getContentProcessingPayloadIdentity(payload);
  return {
    key: getSaveRequestKey({ userId, source, identity }),
    claim: claimRequest(params),
    storeRefusal: (message) =>
      Effect.gen(function* () {
        const request = yield* prepareRequest(params);
        const row = yield* findSaveCandidate(request, request.source);
        const id = (row.unfinished ?? row.failed)?.id;
        const isStored =
          id && (yield* storeSavePayload(params.deps, id, payload, message));
        return isStored ? { id } : yield* insertRequest(request, message);
      }),
  };
}

/** Share an unfinished save or retry the failed save for this import item. */
export function createImportItemTurn(params: {
  deps: FunctionHandlerDeps;
  parentRequestId: string;
  payload: unknown;
  resultPayload?: Record<string, unknown>;
}): SaveRequestTurn {
  const save = describeRequest({
    ...params,
    // A failed item leaves its import. This lets the import retry it.
    resultPayload: {
      ...params.resultPayload,
      importRequestId: params.parentRequestId,
    },
    source: IMPORT_ITEM_SOURCE,
    status: "queued",
  });
  const identity = getContentProcessingPayloadIdentity(save.payload);
  return {
    key: getSaveRequestKey({ ...save, source: SAVE_SOURCE, identity }),
    claim: Effect.gen(function* () {
      const request = yield* prepareRequest(save);
      const { unfinished, failed } = yield* findSaveCandidate(
        request,
        SAVE_SOURCE,
      );
      if (unfinished) {
        const { id } = unfinished;
        const isShared = yield* shareTags(request, id);
        return isShared ? { id, isShared } : { fetchingId: id };
      }
      const restarted =
        failed && (yield* restartWithPayload(request, failed, "failed"));
      return restarted
        ? { ...restarted, retried: true }
        : yield* insertRequest(request);
    }),
  };
}

/** The item of an import is a save of its link too. */
function findSaveCandidate(request: NewRequest, source: string) {
  return Effect.gen(function* () {
    const { deps, userId, payload } = request;
    const identity = getContentProcessingPayloadIdentity(payload);
    if (!userId || !identity) {
      return {
        unfinished: null,
        failed: yield* findFailedRequest({ ...request, source }),
      };
    }
    const row = yield* deps.storage.contentProcessing.findSaveCandidate({
      retrySource: source,
      sources: source === SAVE_SOURCE ? [source, IMPORT_ITEM_SOURCE] : [source],
      userId,
      identity,
    });
    return row?.overall_status === "failed"
      ? { unfinished: null, failed: row }
      : { unfinished: row, failed: null };
  });
}

function getSaveRequestKey(save: {
  userId: string | null;
  source: string;
  identity: ContentProcessingPayloadIdentity | null;
}): string {
  const { userId, source, identity } = save;
  return `save-request:${JSON.stringify([
    userId,
    source,
    identity && isPageByUrl(identity)
      ? identity.value
      : (identity ?? crypto.randomUUID()),
  ])}`;
}

function claimRequest(
  params: SaveRequestParams,
): Effect.Effect<SaveRequestClaim, unknown> {
  let storedFor: string | undefined;
  return Effect.gen(function* () {
    const request = yield* prepareRequest(params);
    const { services } = params.deps;
    const { unfinished: fetching, failed } = yield* findSaveCandidate(
      request,
      request.source,
    );
    if (fetching) {
      const stillFetching = { fetchingId: fetching.id };
      const isQueued = fetching.overall_status === "queued";
      if (
        !isQueued &&
        !params.isContained &&
        storedFor !== fetching.id &&
        (yield* storeSavePayload(params.deps, fetching.id, params.payload))
      ) {
        storedFor = fetching.id;
      }
      const startedAt = Date.parse(fetching.fetch_started_at ?? "");
      if (!isQueued && Date.now() - startedAt < SETTLE_MS) return stillFetching;
      // This save does the work of a queued item, which leaves its import.
      const restarted = yield* services.workOwnership.runIfFree(
        getContentProcessingOwnershipKey(fetching.id),
        isQueued
          ? replaceQueuedItem(params, fetching)
          : restartWithPayload(request, fetching, "running"),
      );
      return (restarted.acquired && restarted.result) || stillFetching;
    }
    if (!failed) return yield* insertRequest(request);
    const restarted = yield* restartWithPayload(request, failed, "failed");
    return restarted
      ? { ...restarted, retried: true }
      : { fetchingId: failed.id };
  });
}

function replaceQueuedItem(
  params: SaveRequestParams,
  queued: ContentProcessingRetryCandidateRow,
): Effect.Effect<ClaimedSaveRequest | null, unknown> {
  return Effect.gen(function* () {
    const { contentProcessing } = params.deps.storage;
    const row = yield* attempt(() => contentProcessing.loadRequest(queued.id));
    const tags = mergeSaveTags(params.payload, row?.original_payload);
    const request = yield* prepareRequest({
      ...params,
      payload: withTags(params.payload, tags),
    });
    const restarted = yield* restartWithPayload(request, queued, "queued");
    return restarted && { ...restarted, ...(tags ? { tags } : {}) };
  });
}

function withTags(payload: unknown, tags: SaveTags | null): unknown {
  return tags ? { ...(payload as object), ...tags } : payload;
}

/**
 * Gives the tags of this save to an unfinished one. A save that runs already
 * takes them just before its fetch ends. False when it took its tags before.
 */
function shareTags(
  request: NewRequest,
  unfinishedId: string,
): Effect.Effect<boolean, unknown> {
  const { contentProcessing } = request.deps.storage;
  return Effect.gen(function* () {
    for (let round = 0; round < MAX_SHARE_ROUNDS; round += 1) {
      const row = yield* attempt(() =>
        contentProcessing.loadRequest(unfinishedId),
      );
      if (!row || !["pending", "running"].includes(row.fetch_status)) {
        return false;
      }
      const tags = mergeSaveTags(row.original_payload, request.payload);
      if (!tags) return true;
      if (row.fetch_finished_at) return false;
      const { payload, originalPayloadHash } = yield* prepareRequest({
        ...request,
        payload: withTags(row.original_payload, tags),
      });
      const isStored = yield* attemptWrite(() =>
        contentProcessing.updateRequestIfUnchanged({
          requestId: row.id,
          updatedAt: row.updated_at,
          patch: {
            original_payload: toCommonJson(payload),
            original_payload_hash: originalPayloadHash,
          },
        }),
      );
      if (isStored) return true;
    }
    return yield* Effect.fail(
      new Error(`Could not add the tags of a save to request ${unfinishedId}`),
    );
  });
}

type RestartFailedRequestParams = {
  deps: FunctionHandlerDeps;
  request: ContentProcessingRequestRow;
  userId: string;
};

function restartRequestById({
  deps,
  request,
  userId,
}: RestartFailedRequestParams): Effect.Effect<{ id: string }, unknown> {
  return Effect.gen(function* () {
    const isRetryable =
      request.user_id === userId &&
      request.source === SAVE_SOURCE &&
      request.parent_request_id == null &&
      request.overall_status === "failed" &&
      request.current_stage === "fetch" &&
      request.fetch_status === "failed" &&
      request.last_error_stage === "fetch";
    const restarted = isRetryable
      ? yield* restartContentProcessingRequest({
          deps,
          requestId: request.id,
          fetchStatus: "failed",
          fetchAttempts: request.fetch_attempts,
          status: "running",
          source: request.source,
          parentRequestId: null,
          contentEntityId: null,
          contentType: null,
          currentStage: "fetch",
          resultPayload: {},
          shouldSkipAutoTagging: isSelectorRequest({
            payload: request.original_payload,
          }),
        })
      : null;
    if (!restarted) {
      return yield* Effect.fail(
        new Error("Failed save request is no longer retryable"),
      );
    }
    return restarted;
  });
}

/** A new try of one failed request. A save of the same item waits for it. */
export function createFailedSaveRetryTurn(
  params: RestartFailedRequestParams,
): SaveRequestTurn {
  const { original_payload: payload, source } = params.request;
  return {
    key: getSaveRequestKey({
      userId: params.userId,
      source,
      identity: getContentProcessingPayloadIdentity(payload),
    }),
    claim: restartRequestById(params),
  };
}

/**
 * The item a save payload is about: its type and its URL, external id or id,
 * in that order. The URL of a highlight or a note is that of its page, so
 * these use their id first. A payload without any of them has no identity, and
 * only an identical payload counts as the same save.
 */
export function getContentProcessingPayloadIdentity(
  payload: unknown,
): ContentProcessingPayloadIdentity | null {
  const fields = getPayloadData(payload);
  if (!fields) {
    return null;
  }
  const type =
    typeof fields.type === "string" && fields.type.length > 0
      ? fields.type
      : null;
  const isOnPage = type === "selector" || type === "annotation";
  for (const field of isOnPage
    ? (["id", "external_id"] as const)
    : (["url", "external_id", "id"] as const)) {
    const value = fields[field];
    if (typeof value === "string" && value.length > 0) {
      return { type, field, value };
    }
  }
  return null;
}

function restartContentProcessingRequest(params: {
  deps: ContentProcessingStorageDeps;
  requestId: string;
  fetchStatus: "queued" | "failed" | "running";
  fetchAttempts: number;
  status: ContentProcessingOverallStatus;
  source: string;
  parentRequestId: string | null;
  originalPayload?: { payload: unknown; hash: string };
  contentEntityId: string | null;
  contentType: string | null;
  currentStage: ContentProcessingStage | "completed";
  resultPayload: Record<string, unknown>;
  shouldSkipAutoTagging: boolean;
}): Effect.Effect<{ id: string } | null, unknown> {
  const { contentProcessing } = params.deps.storage;
  return contentProcessing.restartFetch({
    requestId: params.requestId,
    fetchStatus: params.fetchStatus,
    fetchAttempts: params.fetchAttempts,
    patch: {
      ...(params.originalPayload
        ? {
            original_payload: toCommonJson(params.originalPayload.payload),
            original_payload_hash: params.originalPayload.hash,
          }
        : {}),
      source: params.source,
      parent_request_id: params.parentRequestId,
      content_entity_id: params.contentEntityId,
      content_type: params.contentType,
      result_payload: toCommonJson(params.resultPayload),
      current_stage: params.currentStage,
      ...startFetch(params.status, params.fetchAttempts),
      fetch_error: null,
      fetch_finished_at: null,
      enrichment_status: "pending",
      enrichment_error: null,
      enrichment_started_at: null,
      enrichment_finished_at: null,
      indexing_status: "pending",
      indexing_error: null,
      indexing_started_at: null,
      indexing_finished_at: null,
      auto_tagging_status: params.shouldSkipAutoTagging ? "skipped" : "pending",
      auto_tagging_error: null,
      auto_tagging_started_at: null,
      auto_tagging_finished_at: params.shouldSkipAutoTagging ? nowIso() : null,
      last_error_stage: null,
      last_error_message: null,
    },
  });
}
