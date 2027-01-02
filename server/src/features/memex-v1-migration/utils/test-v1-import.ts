import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { expect, onTestFinished, vi } from "vitest";
import { BACKGROUND_WORKER_USER_ID_HEADER } from "../../core/utils/background-worker-service-auth";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import youtubeAnswers from "../../youtube/testing/youtube-video-availability-captures.json";
import { YoutubeService } from "../../youtube/services/youtube-service";
import { createMemexV1ImportCollection } from "../../core/live/create-memex-v1-migration-worker";
import { createSocialProvider } from "../../core/live/create-social-provider";
import { createTwitterService } from "../../core/live/create-social-services";
import { providerResponseTape } from "../../core/live/provider-response-tape";
import type { TestBackend } from "../../core/tests/api";
import { describeRequest } from "../../core/tests/stop-point";
import { startTestFunctionRuntime } from "../../core/tests/test-function-runtime";
import { setUpOldRequests } from "../../core/tests/test-old-requests";
import { createTestBackendServices } from "../../core/tests/test-services";
import { TestYoutubeTranscriptService } from "../../core/tests/test-youtube-services";
import { WebFetchFailedError } from "../../page-interactions/types";
import { SaveContentBulkImportWorkerLogic } from "../../save-content-bulk-import/logic/save-content-bulk-import-worker-logic";
import { SaveContentBulkImportWorkerService } from "../../save-content-bulk-import/services/save-content-bulk-import-worker-service";
import { SaveContentBulkImportStorage } from "../../save-content-bulk-import/storage/save-content-bulk-import-storage";
import { resolveSocialContentProviderConfig } from "../../social-content/utils/provider-config";
import { X_API_BASE_URL } from "../../social-content/utils/x-api";
import { SelfServeMigrationLogic } from "../logic/self-serve-migration-logic";
import { MigrationWorkerService } from "../services/migration-worker-service";
import { MemexV1MigrationStorage } from "../storage/memex-v1-migration-storage";
import { createTestMigration, PNG } from "./test-migration-worker";

const WORKERS_URL = "https://workers.test/";
const V1_COPIES_URL = "https://firebasestorage.googleapis.com/";
export const V1_IMAGES_URL =
  "https://cloudfare-memex.memex.workers.dev/images/get";
export const CREATED_AT = Date.UTC(2021, 4, 6);

const MIGRATION_WORKER_URL = "https://migration-worker.test/";
const CAPTURES = "../../../../database/seed/object-storage/content-bodies/";

/** Public pages of the example library, as `server/database/seed` keeps them. */
const PAGES = {
  moloch: {
    url: "https://www.slatestarcodexabridged.com/Meditations-On-Moloch",
    title: "Meditations On Moloch",
    capture:
      "2e662ff2-5b94-5e7c-b3c7-9e7823d2cd49/html/61e843af52db591005032365c05a9af547abc15b38694e7f458edae1bfe8d50a.html",
  },
  romanesque: {
    url: "https://en.wikipedia.org/wiki/Romanesque_art",
    title: "Romanesque art - Wikipedia",
    capture:
      "7154ecde-adbd-5a3b-8c92-4a58d08eb4f3/html/4f69d3951389b310a9678e78ce74efbbd9c512b05cef3468185778887c51bd33.html",
  },
};
export type V1PageId = keyof typeof PAGES;

export const capturedHtml = (id: V1PageId) =>
  readFileSync(new URL(CAPTURES + PAGES[id].capture, import.meta.url), "utf8");

type ItemRow = {
  id: string;
  source: string;
  overall_status: string;
  fetch_status: string;
  fetch_attempts: number;
  content_entity_id: string | null;
  last_error_message: string | null;
  result_payload: Record<string, unknown>;
  original_payload: {
    data: Record<string, unknown> & {
      migration_source: { collection: string; source_id: string };
    };
    tag_ids?: string[];
    pdfSourceStorage?: { storagePath: string };
    afterRequest?: { requestId: string };
  };
};

/**
 * A V1 library whose import runs on the test stack. The collector, the bulk
 * import, the save endpoint and the database are real. V1 and the web answer
 * with captured pages.
 */
export async function setUpV1Import(stackBackend: TestBackend) {
  onTestFinished(() => stackBackend.close());
  const { db, stack } = stackBackend;
  const stackFetch = globalThis.fetch;
  const { backend, workerOptions } = createTestMigration();
  process.env.BACKGROUND_WORKERS_URL = WORKERS_URL;
  onTestFinished(() => {
    delete process.env.BACKGROUND_WORKERS_URL;
  });

  /** Pages that the site refuses. */
  const forbidden = new Set<string>();
  /** Pages whose check does not answer, which is a fault of the server. */
  const unchecked = new Set<V1PageId>();
  const web = { beforePage: async () => {} };
  const lostCopies = new Set<string>();
  /** What the X API answers, by the path of the request. */
  const xAnswers = new Map<string, string>();
  const handedOver: unknown[] = [];
  const workers = { accept: true, hang: false };
  const requested: string[] = [];
  const migrationWorker = { isReachable: true };
  let beforeRequest = async (_request: string) => {};
  let beforeAnswer = async (_request: string) => {};
  backend.transport = async (input, init) => {
    const request = describeRequest(input, init);
    await beforeRequest(request);
    if (request.includes(` ${WORKERS_URL}`)) {
      if (!workers.accept) return new Response("busy", { status: 400 });
      if (workers.hang) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("The connection is gone")),
          );
        });
      }
      handedOver.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    if (request.includes(` ${MIGRATION_WORKER_URL}`)) {
      requested.push(JSON.parse(String(init?.body)).runId);
      return new Response("", {
        status: migrationWorker.isReachable ? 202 : 503,
      });
    }
    if (request.includes(V1_COPIES_URL)) {
      const id = decodeURIComponent(request).match(/\/docContent\/(\w+)/)![1];
      return lostCopies.has(id!)
        ? new Response("", { status: 403 })
        : new Response(capturedHtml(id as V1PageId), {
            headers: { "content-type": "text/html" },
          });
    }
    if (request.includes(` ${X_API_BASE_URL}/`)) {
      const path = [...xAnswers.keys()].find((key) =>
        request.includes(` ${X_API_BASE_URL}${key}?`),
      );
      return new Response(path && xAnswers.get(path), {
        status: path ? 200 : 404,
        headers: { "content-type": "application/json" },
      });
    }
    const isStack = [stack.apiUrl, stack.baseUrl, stack.qdrantUrl].some(
      (origin) => request.includes(` ${origin}`),
    );
    const answer = await (isStack ? stackFetch : backend.fetch)(input, init);
    await beforeAnswer(request);
    return answer;
  };
  backend.routes.set(`${V1_IMAGES_URL}?id=photo`, () => ({
    body: PNG,
    type: "image/png",
  }));

  const {
    deps: baseDeps,
    user,
    otherProcess: stackLocks,
  } = await setUpOldRequests(stackBackend);
  // The workers of the test stack leave an item alone only when its lock is in
  // their database.
  vi.stubGlobal(Symbol.for("memex.workOwnership"), stackLocks);
  const { pageInteractions, typeSafe } = createTestBackendServices();
  const pageOf = new Map<string, V1PageId>();
  const xEnvironment: Record<string, string> = {
    MEMEX_SOCIAL_X_PROVIDER_MODE: "x",
    X_API_BEARER_TOKEN: randomUUID(),
  };
  // The runtime removes them when it closes.
  for (const [name, value] of Object.entries(xEnvironment))
    vi.stubEnv(name, value);
  // The video provider has no answer, so a save asks YouTube itself.
  const askYoutube = async (input: RequestInfo | URL) => {
    const address = new URL(input instanceof Request ? input.url : input);
    const isOembed = address.pathname === "/oembed";
    const video = isOembed
      ? new URL(address.searchParams.get("url")!)
      : address;
    const answers = new Map(Object.entries(youtubeAnswers.videos)).get(
      video.searchParams.get("v")!,
    );
    const answer = isOembed ? answers?.oembed : answers?.watch;
    return new Response(answer?.body, {
      status: answer?.status ?? 503,
      headers: { "content-type": answer?.contentType ?? "text/plain" },
    });
  };
  // The pages have no icon.
  const runtime = await startTestFunctionRuntime(stack, {
    twitter: createTwitterService(
      createSocialProvider(
        resolveSocialContentProviderConfig((name) => xEnvironment[name]),
        providerResponseTape,
      ).acquire,
    ),
    youtube: new YoutubeService({ fetch: askYoutube }),
    youtubeTranscripts: new TestYoutubeTranscriptService({
      fetchVideoInfo: () => Promise.reject(new Error("No answer")),
    }),
    pageInteractions: Object.assign(
      Object.create(pageInteractions) as typeof pageInteractions,
      {
        fetchPublicUrlResponse: ({ url }: { url: string }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => web.beforePage());
            const page = pageOf.get(url);
            if (!page) {
              return yield* Effect.fail(new WebFetchFailedError("No answer"));
            }
            const html = capturedHtml(page);
            const response = new Response(html, {
              status: forbidden.has(url) ? 403 : 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
            Object.defineProperty(response, "url", { value: url });
            return { response, bytes: new TextEncoder().encode(html) };
          }),
        fetchFirecrawlWebContentEffect: () =>
          Effect.fail(new WebFetchFailedError("No answer")),
        fetchFeedCandidate: () => Effect.fail(new Error("No feed")),
      },
    ),
    faviconDiscovery: {
      fetchDuckDuckGoIconUrl: () => Effect.succeed(null),
      fetchPageHtml: () => Effect.succeed(null),
      fetchManifest: () => Effect.succeed(null),
      fetchFaviconData: () => Effect.succeed(null),
      verifyFaviconUrl: () => Effect.succeed(false),
    },
    typeSafe: {
      hasApiKey: () => true,
      evaluate: ({ state }: { state: string }) =>
        [...unchecked].some((id) => state.includes(PAGES[id].url))
          ? Effect.fail(new Error("No answer"))
          : Effect.succeed({
              model: "test",
              answers: { content: { type: "choice", choice: "usable" } },
              usage: { input_tokens: 0, output_tokens: 0 },
            }),
    } as unknown as typeof typeSafe,
  });
  onTestFinished(() => runtime.close());
  onTestFinished(() => runtime.waitForBackgroundTasks());
  const deps: FunctionHandlerDeps = { ...baseDeps, userId: user.id };
  onTestFinished(async () => {
    await db.query(
      "delete from public.content_processing_requests where user_id = $1",
      [user.id],
    );
  });

  const legacyFirebaseUid = `v1-${randomUUID()}`;
  const selfServe = new SelfServeMigrationLogic({
    storage: {
      imports: new MemexV1MigrationStorage({ db: deps.db }),
      contentProcessing: deps.storage.contentProcessing,
    },
    services: {
      migrationWorker: new MigrationWorkerService({
        origin: MIGRATION_WORKER_URL,
        token: randomUUID(),
      }),
    },
    createProcessingRequest: (params) =>
      deps.pageInteractionsRuntimeWorkflow.contentProcessing.createContentProcessingRequest(
        { ...params, deps },
      ),
  });
  const saving = { now: 0, most: 0, before: async (_itemId: string) => {} };
  const bulkImport = new SaveContentBulkImportWorkerLogic({
    concurrency: 100,
    functionDeps: { ...deps, isServiceRequest: true },
    storage: new SaveContentBulkImportStorage({ db: deps.db }),
    service: new SaveContentBulkImportWorkerService({
      functionUrl: `${runtime.functionsUrl}/save-content-entity`,
      serviceRoleKey: stack.serviceRoleKey,
      workerServiceToken: Object.values(runtime.workerHeaders)[0]!,
      fetch: async (input, init) => {
        saving.now += 1;
        saving.most = Math.max(saving.most, saving.now);
        await saving.before(JSON.parse(String(init?.body)).processingRequestId);
        return stackFetch(input, init).finally(() => {
          saving.now -= 1;
        });
      },
    }),
  });

  const collection = createMemexV1ImportCollection(workerOptions);
  return {
    backend,
    collection,
    deps,
    db,
    user,
    selfServe,
    legacyFirebaseUid,
    bulkImport,
    saving,
    forbidden,
    unchecked,
    web,
    lostCopies,
    xAnswers,
    workers,
    migrationWorker,
    handedOver,
    requested,
    onRequest: (action: (request: string) => Promise<void>) => {
      beforeRequest = action;
    },
    /** Runs when the server has answered and before the caller gets it. */
    onAnswer: (action: (request: string) => Promise<void>) => {
      beforeAnswer = action;
    },
    /** The number gives the page of each test its own shared row. */
    addPage(id: V1PageId, age = 0) {
      const url = `${PAGES[id].url}?curid=${randomUUID()}`;
      pageOf.set(url, id);
      backend.addDocument("personalContentMetadata", id, {
        canonicalUrl: url,
        title: PAGES[id].title,
        createdWhen: CREATED_AT + age,
      });
      return url;
    },
    addTo(
      collection: "personalContentMetadata" | "personalAnnotation",
      objectId: string,
      personalTag: string,
    ) {
      backend.addDocument(
        "personalTagConnection",
        `${objectId}-${personalTag}`,
        {
          personalTag,
          collection,
          objectId,
        },
      );
    },
    otherUser: await stackBackend.createUser(),
    start: (v1Account = legacyFirebaseUid, userId = user.id) =>
      selfServe.start({ userId, legacyFirebaseUid: v1Account }),
    status: () =>
      selfServe.readStatus(user.id).pipe(Effect.map(({ status }) => status)),
    collect: (importId: string) => collection.collect(importId),
    save: (parentRequestId: string) =>
      bulkImport
        .processImport({ parentRequestId, recovery: false })
        .pipe(
          Effect.tap(() =>
            Effect.promise(() => runtime.waitForBackgroundTasks()),
          ),
        ),
    /** The user tries one failed item again from the list of failed saves. */
    retryItem: async (processingRequestId: string) => {
      const response = await stackFetch(
        `${runtime.functionsUrl}/save-content-entity`,
        {
          method: "POST",
          headers: {
            ...runtime.workerHeaders,
            [BACKGROUND_WORKER_USER_ID_HEADER]: user.id,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "retryFailedSaveContentProcessingRequest",
            processingRequestId,
          }),
        },
      );
      const text = await response.text();
      await runtime.waitForBackgroundTasks();
      return { status: response.status, text };
    },
    /** The queued pages and notes, by their V1 ID. */
    items: async () => {
      const { rows } = await db.query<ItemRow>(
        `select * from public.content_processing_requests
          where user_id = $1
            and original_payload->'data'->'migration_source' is not null`,
        [user.id],
      );
      const items = new Map(
        rows.map((row) => [
          row.original_payload.data.migration_source.source_id,
          row,
        ]),
      );
      expect(items.size).toBe(rows.length);
      return items;
    },
    importRow: async (importId: string) =>
      (
        await db.query<{
          overall_status: string;
          result_payload: Record<string, unknown>;
        }>("select * from public.content_processing_requests where id = $1", [
          importId,
        ])
      ).rows[0]!,
    /** The saved library as the user sees it. */
    library: async () =>
      (
        await db.query<{
          id: string;
          type: string;
          metadata: Record<string, unknown>;
          created_at: Date;
          tags: string[] | null;
          related: string[] | null;
        }>(
          `select content.id, content.type, content.metadata, library.created_at,
                  (select array_agg(tag.name order by tag.name)
                     from public.user_content_entity_tags link
                     join public.user_tags tag on tag.id = link.tag_id
                    where link.content_entity_id = content.id
                      and tag.user_id = $1) as tags,
                  (select array_agg(target_id::text)
                     from public.content_entities_relationships
                    where source_id = content.id) as related
             from public.user_content_entities library
             join public.content_entities content on content.id = library.content_id
            where library.user_id = $1`,
          [user.id],
        )
      ).rows,
    tags: async () =>
      (
        await db.query<{ name: string; created_at: Date }>(
          "select name, created_at from public.user_tags where user_id = $1 order by name",
          [user.id],
        )
      ).rows,
  };
}
