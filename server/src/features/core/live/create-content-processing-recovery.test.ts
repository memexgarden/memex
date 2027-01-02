/** The recovery and the queue on the real database, beside another process. */
import { randomUUID } from "node:crypto";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { Effect } from "effect";
import { Client } from "pg";
import { expect, onTestFinished, test } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { ContentProcessingStorage } from "../../content-processing/storage/content-processing-storage";
import type { ContentProcessingRequestRow } from "../../content-processing/storage/types";
import { createSaveRequestTurn } from "../../content-processing/utils/create-content-processing-request";
import {
  markContentProcessingStageCompleted,
  markContentProcessingStageRunning,
} from "../../content-processing/utils/processing-requests";
import { SearchStorage } from "../../search/storage/search-storage";
import { PostgresWorkOwnershipService } from "../services/postgres-work-ownership-service";
import { createTestBackend } from "../tests/api";
import { createRequestHolder } from "../tests/hold-processing-requests";
import { withInProcessContentQueue } from "./test-in-process-content-queue";
import { createTestBackendServices } from "../tests/test-services";
import { createContentProcessingRecoveryLogic } from "./create-content-processing-recovery";
import { setupDatabaseDeps } from "./setup-deps";

/**
 * Leaves the open saves of the other tests in this database alone, and lets
 * another process write once: after the listing, or between the read and the
 * write of a count.
 */
class InterleavedStorage extends ContentProcessingStorage {
  requestId = "";
  afterListing: () => Promise<void> = async () => {};
  beforeCount: () => Promise<void> = async () => {};

  override listInterruptedRequests(
    ...args: Parameters<ContentProcessingStorage["listInterruptedRequests"]>
  ) {
    return super.listInterruptedRequests(...args).pipe(
      Effect.map((requests) =>
        requests.filter(({ id }) => id === this.requestId),
      ),
      Effect.tap(() => Effect.promise(() => this.afterListing())),
    );
  }

  override updateRequestIfAttemptsUnchanged(
    ...args: Parameters<
      ContentProcessingStorage["updateRequestIfAttemptsUnchanged"]
    >
  ) {
    const change = this.beforeCount;
    this.beforeCount = async () => {};
    return Effect.promise(change).pipe(
      Effect.andThen(super.updateRequestIfAttemptsUnchanged(...args)),
    );
  }
}

/** Leaves the pending pages of the other tests in this database alone. */
class OwnPagesSearchStorage extends SearchStorage {
  /** The saves of these tests have no page yet. */
  ownPageIds: string[] = [];

  override async listEntitiesWithPendingSearchChunkEmbeddings() {
    const pending = await super.listEntitiesWithPendingSearchChunkEmbeddings();
    return pending.filter(({ entityId }) => this.ownPageIds.includes(entityId));
  }
}

/** A save whose indexing stopped. */
async function setUp() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const requestId = randomUUID();
  await backend.db.query(
    `insert into public.content_processing_requests
       (id, original_payload, current_stage, overall_status,
        fetch_status, enrichment_status, auto_tagging_status, indexing_status,
        indexing_attempts, updated_at)
     values ($1, '{}', 'indexing', 'queued',
       'completed', 'completed', 'skipped', 'running', 1,
       now() - interval '1 minute')`,
    [requestId],
  );
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_processing_requests where id = $1",
      [requestId],
    );
  });
  const db = backend.serviceClient;
  const logger = new MemoryLoggerService();
  const reported: string[] = [];
  const workOwnership = new PostgresWorkOwnershipService({
    createClient: async () =>
      new Client({ connectionString: backend.stack.databaseUrl }),
    onError: (error) => {
      throw error;
    },
    idleCloseMs: 0,
  });
  const testServices = createTestBackendServices();
  const services = {
    ...testServices,
    logger,
    workOwnership,
    backendSentry: Object.assign(Object.create(testServices.backendSentry), {
      captureException: (error: Error) => reported.push(error.message),
    }),
  };
  const createDeps = (
    item: Partial<Parameters<typeof setupDatabaseDeps>[0]> & {
      userId?: string | null;
    } = {},
  ) => {
    const deps = setupDatabaseDeps({ services: item.services ?? services });
    const contentProcessing = new InterleavedStorage({ db });
    contentProcessing.requestId = requestId;
    return {
      ...deps,
      storage: {
        ...deps.storage,
        contentProcessing,
        search: new OwnPagesSearchStorage({
          db,
          directQueries: deps.storage.search.directQueries,
        }),
      },
      userId: item.userId ?? null,
      isServiceRequest: true,
      request: new Request(backend.stack.apiUrl),
      getApiUrl: () => backend.stack.apiUrl,
    };
  };
  return {
    requestId,
    readErrors: () => ({
      logged: logger.entries
        .filter(({ level }) => level === "error")
        .map(({ fields }) => (fields?.error as Error | undefined)?.message),
      reported,
    }),
    otherProcess: {
      storage: { contentProcessing: new ContentProcessingStorage({ db }) },
      services: { workOwnership },
    },
    /** Gives the save its content, with the result of the indexing. */
    storeResult: async () => {
      const entityId = randomUUID();
      onTestFinished(async () => {
        await backend.db.query(
          "delete from public.content_entities where id = $1",
          [entityId],
        );
      });
      await backend.db.query(
        `insert into public.content_entities (id, type, metadata)
         values ($1, 'web', '{"title": "Sourdough"}')`,
        [entityId],
      );
      await backend.db.query(
        `update public.content_processing_requests
            set content_entity_id = $2, content_type = 'web',
                result_payload = '{"indexingCheckpoint": {
                  "indexingStartedAt": null,
                  "result": {"success": true, "embeddingUpdated": true}
                }}'
          where id = $1`,
        [requestId, entityId],
      );
    },
    /** Makes the save one that stopped during its fetch, an hour ago. */
    stopDuringFetch: async (payload: object) => {
      const user = await backend.createUser();
      await backend.db.query(
        `update public.content_processing_requests
            set user_id = $2, original_payload = $3, result_payload = '{}',
                source = 'save-content-entity', current_stage = 'fetch',
                overall_status = 'running',
                fetch_status = 'running', fetch_attempts = 1,
                fetch_started_at = now() - interval '1 hour',
                enrichment_status = 'pending', indexing_status = 'pending',
                auto_tagging_status = 'pending', indexing_attempts = 0
          where id = $1`,
        [requestId, user.id, JSON.stringify(payload)],
      );
      return user.id;
    },
    /** Fetches and tags. */
    recover: (afterListing: () => Promise<void>) => {
      const deps = createDeps();
      deps.storage.contentProcessing.afterListing = afterListing;
      return Effect.runPromise(
        createContentProcessingRecoveryLogic(deps).recover(),
      );
    },
    /** Analyzes and indexes. */
    processQueue: async (beforeCount: () => Promise<void> = async () => {}) => {
      const hold = await createRequestHolder(backend);
      await hold(requestId);
      await backend.db.query(
        "update public.content_processing_requests set overall_status = 'running' where id = $1",
        [requestId],
      );
      const { contentProcessingRunner } = withInProcessContentQueue(
        services,
        (item) => {
          const deps = createDeps(item);
          deps.storage.contentProcessing.beforeCount = beforeCount;
          return deps;
        },
      );
      await Effect.runPromise(
        contentProcessingRunner.trigger({ processingRequestId: requestId }),
      );
    },
    readRow: async () => {
      const result = await backend.db.query<ContentProcessingRequestRow>(
        "select * from public.content_processing_requests where id = $1",
        [requestId],
      );
      return result.rows[0]!;
    },
  };
}

test("counts a resumed run beside a run that another process starts", async () => {
  const { requestId, otherProcess, processQueue, readRow, storeResult } =
    await setUp();
  await storeResult();

  await processQueue(() =>
    markContentProcessingStageRunning({
      deps: otherProcess,
      requestId,
      stage: "indexing",
    }),
  );

  expect((await readRow()).indexing_attempts).toBe(3);
});

test("a save that ends while the queue takes it is no failure", async () => {
  const {
    requestId,
    otherProcess,
    processQueue,
    readErrors,
    readRow,
    storeResult,
  } = await setUp();
  await storeResult();

  await processQueue(() =>
    markContentProcessingStageCompleted({
      deps: otherProcess,
      requestId,
      stage: "indexing",
    }),
  );

  expect(readErrors()).toEqual({ logged: [], reported: [] });

  expect(await readRow()).toMatchObject({
    overall_status: "completed",
    indexing_status: "completed",
    indexing_error: null,
    last_error_message: null,
  });
});

test("a save that a new try took after the listing is left to that try", async () => {
  const { requestId, otherProcess, recover, readRow, stopDuringFetch } =
    await setUp();
  const payload = { data: { type: "web", url: "https://example.com/bread" } };
  const userId = await stopDuringFetch(payload);

  const result = await recover(async () => {
    const claimed = await Effect.runPromise(
      createSaveRequestTurn({
        deps: { ...otherProcess, userId },
        payload,
      }).claim,
    );
    expect(claimed).toEqual({ id: requestId });
  });

  expect(result).toMatchObject({
    unfinishedRequestCount: 1,
    resumedRequestCount: 0,
    failedRequestCount: 0,
  });
  expect(await readRow()).toMatchObject({
    overall_status: "running",
    fetch_status: "running",
    fetch_attempts: 2,
  });
});

test("an open save without its content is reported and fails", async () => {
  const { processQueue, readErrors, readRow } = await setUp();
  const message = "The saved content no longer exists. Save the item again.";

  await processQueue();

  const { logged, reported } = readErrors();
  expect(logged).toContain(message);
  expect(reported).toContain(message);
  expect(await readRow()).toMatchObject({
    overall_status: "failed",
    indexing_status: "failed",
    indexing_error: message,
  });
});

test("resumes the stored payload after a stop before authorization", async () => {
  const { stopDuringFetch, recover, readRow } = await setUp();
  const payload = {
    data: {
      type: "annotation",
      id: randomUUID(),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "A note after restart" }],
          },
        ],
      },
    },
  };
  const userId = await stopDuringFetch(payload);
  await recover(async () => {});
  expect(await readRow()).toMatchObject({
    user_id: userId,
    original_payload: payload,
    fetch_status: "completed",
    fetch_attempts: 2,
    content_entity_id: payload.data.id,
  });
});
