/** Which request a new try of a save uses, on the real database. */
import { randomUUID } from "node:crypto";
import { Clock, Duration, Effect, Fiber } from "effect";
import { Client } from "pg";
import { expect, onTestFinished, test } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { PostgresWorkOwnershipService } from "../services/postgres-work-ownership-service";
import { describeRequest } from "./stop-point";
import { createTestBackend } from "./api";
import { createTestBackendServices } from "./test-services";
import { getContentProcessingOwnershipKey } from "../utils/content-processing-ownership";
import { claimSaveRequest } from "../../page-interactions/utils/run-in-save-turn";
import type { SaveRequestClaim } from "../../content-processing/types";
import { ContentProcessingStorage } from "../../content-processing/storage/content-processing-storage";
import {
  createSaveRequestTurn,
  createContentProcessingRequest,
} from "../../content-processing/utils/create-content-processing-request";
import { failCurrentContentProcessingStage } from "../../content-processing/utils/processing-requests";

const PAGE = "https://example.com/article";

function getId(claim: SaveRequestClaim): string {
  if (!("id" in claim)) throw new Error("Another save fetches the item");
  return claim.id;
}

/** Each wait ends soon, and the clock moves on by at least a minute. */
const withFastMinutes = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.clockWith((clock) => {
    let passed = 0;
    const now = () => clock.currentTimeMillisUnsafe() + passed;
    return Effect.provideService(work, Clock.Clock, {
      ...clock,
      currentTimeMillisUnsafe: now,
      currentTimeMillis: Effect.sync(now),
      sleep: (duration) =>
        clock.sleep(Duration.millis(1)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              passed += Math.max(60_000, Duration.toMillis(duration));
            }),
          ),
        ),
    });
  });

async function setUp(serviceTransport?: typeof fetch) {
  const backend = await createTestBackend({ serviceTransport });
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  // The rows outlive the user, and a recovery would find those that run.
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_processing_requests where user_id = $1",
      [user.id],
    );
  });
  /** Each server process has a database session of its own for its locks. */
  const createServer = () => {
    const workOwnership = new PostgresWorkOwnershipService({
      createClient: async () =>
        new Client({ connectionString: backend.stack.databaseUrl }),
      onError: () => {},
      idleCloseMs: 0,
    });
    const deps = {
      services: { workOwnership },
      storage: {
        contentProcessing: new ContentProcessingStorage({
          db: backend.serviceClient,
        }),
      },
      userId: user.id,
    };
    /** The save of a client, which waits while another one fetches the item. */
    const saveInTurn = () => {
      const payload = { data: { type: "web" as const, url: PAGE } };
      return claimSaveRequest(
        {
          workOwnership,
          backendSentry: createTestBackendServices().backendSentry,
        },
        createSaveRequestTurn({ deps, payload }),
      );
    };
    return {
      deps,
      workOwnership,
      saveInTurn,
      save: (data: Record<string, unknown> = {}) =>
        Effect.runPromise(
          createSaveRequestTurn({
            deps,
            payload: { data: { type: "web", url: PAGE, ...data } },
          }).claim,
        ),
      fail: (requestId: string) =>
        failCurrentContentProcessingStage({
          deps,
          requestId,
          error: new Error("The page did not answer"),
        }),
    };
  };
  return {
    createServer,
    startedAnHourAgo: (requestId: string) =>
      backend.db.query(
        `update public.content_processing_requests
            set fetch_started_at = now() - interval '1 hour' where id = $1`,
        [requestId],
      ),
    requests: async () => {
      const { rows } = await backend.db.query(
        `select id, fetch_status, fetch_attempts
           from public.content_processing_requests where user_id = $1
          order by created_at`,
        [user.id],
      );
      return rows;
    },
    readRequest: async (requestId: string) => {
      const { rows } = await backend.db.query(
        `select original_payload as payload, overall_status, fetch_status,
                enrichment_status, auto_tagging_status, last_error_stage
           from public.content_processing_requests where id = $1`,
        [requestId],
      );
      return rows[0];
    },
  };
}

test("a save that another process still fetches keeps its request", async () => {
  const { createServer, requests, startedAnHourAgo } = await setUp();
  const [first, second] = [createServer(), createServer()];
  const id = getId(await first.save());

  expect(await second.save()).toEqual({ fetchingId: id });

  await startedAnHourAgo(id);
  await Effect.runPromise(
    first.workOwnership.hold(
      getContentProcessingOwnershipKey(id),
      Effect.promise(async () =>
        expect(await second.save()).toEqual({ fetchingId: id }),
      ),
    ),
  );
  expect(await requests()).toEqual([
    { id, fetch_status: "running", fetch_attempts: 1 },
  ]);
});

test("a save takes the request that a stopped process left behind", async () => {
  const { createServer, requests, startedAnHourAgo } = await setUp();
  const id = getId(await createServer().save());
  await startedAnHourAgo(id);

  expect(await createServer().save()).toEqual({ id });

  expect(await requests()).toEqual([
    { id, fetch_status: "running", fetch_attempts: 2 },
  ]);
});

test("other links, other types and each note on a page have their own request", async () => {
  const { createServer, requests } = await setUp();
  const { fail, save } = createServer();
  const items = [
    {},
    { url: `${PAGE}?page=2` },
    { type: "pdf" },
    { type: "annotation", id: randomUUID() },
    { type: "annotation", id: randomUUID() },
    { type: "selector", id: randomUUID() },
    { type: "selector", id: randomUUID() },
  ];
  const ids: string[] = [];
  for (const item of items) {
    const id = getId(await save(item));
    ids.push(id);
    await fail(id);
  }

  expect(new Set(ids).size).toBe(items.length);
  for (const [index, item] of items.entries()) {
    expect(await save(item)).toEqual({ id: ids[index], retried: true });
  }
  expect(await requests()).toHaveLength(items.length);
});

test("a new try stores its payload and starts each stage again", async () => {
  const { createServer, readRequest } = await setUp();
  const { deps, fail } = createServer();
  const data = { type: "web", url: PAGE };
  const { id } = await createContentProcessingRequest({
    deps,
    payload: { data },
    skipAutoTagging: true,
  });
  await fail(id);
  const payload = { data, tag_ids: [randomUUID()] };

  const request = await createContentProcessingRequest({
    deps,
    payload,
    retryFailedMatchingPayload: true,
  });

  expect(request).toEqual({ id, retried: true });
  expect(await readRequest(id)).toEqual({
    payload,
    overall_status: "running",
    fetch_status: "running",
    enrichment_status: "pending",
    auto_tagging_status: "pending",
    last_error_stage: null,
  });
});

test("a try takes no request that another one restarted first", async () => {
  const { createServer, requests } = await setUp();
  const { deps, fail, save } = createServer();
  const id = getId(await save());
  await fail(id);
  const { contentProcessing } = deps.storage;
  const findFailed =
    contentProcessing.findFailedRetryCandidate.bind(contentProcessing);
  contentProcessing.findFailedRetryCandidate = async (params) => {
    const failed = await findFailed(params);
    await createServer().save();
    return failed;
  };

  const request = await createContentProcessingRequest({
    deps,
    payload: { data: { type: "web", url: PAGE } },
    retryFailedMatchingPayload: true,
  });

  expect(request.id).not.toBe(id);
  expect(await requests()).toEqual([
    { id, fetch_status: "running", fetch_attempts: 2 },
    { id: request.id, fetch_status: "running", fetch_attempts: 1 },
  ]);
});

test("a save that waits too long names the request that still runs", async () => {
  const { createServer, requests } = await setUp();
  const id = getId(await createServer().save());

  await expect(
    Effect.runPromise(withFastMinutes(createServer().saveInTurn())),
  ).rejects.toMatchObject({
    code: "CONTENT_PROCESSING_PENDING",
    requestId: id,
    currentStage: "fetch",
    retryable: true,
  });

  expect(await requests()).toEqual([
    { id, fetch_status: "running", fetch_attempts: 1 },
  ]);
});

test("a save whose wait is stopped takes no request afterwards", async () => {
  const { createServer, requests } = await setUp();
  const { fail, save } = createServer();
  const id = getId(await save());
  // A receipt runs in a part that nothing else can stop.
  const waiting = Effect.runFork(
    Effect.uninterruptible(createServer().saveInTurn()),
  );
  await new Promise((resolve) => setTimeout(resolve, 600));

  await Effect.runPromise(Fiber.interrupt(waiting));
  await fail(id);
  await new Promise((resolve) => setTimeout(resolve, 600));

  expect(await requests()).toEqual([
    { id, fetch_status: "failed", fetch_attempts: 1 },
  ]);
});

test("a running save takes priority over a newer failed save, then the latest eligible failure wins", async () => {
  const { createServer, requests } = await setUp();
  const { deps, save, fail } = createServer();
  const running = getId(await save());
  const payload = { data: { type: "web", url: PAGE } };
  const failed = await createContentProcessingRequest({ deps, payload });
  await fail(failed.id);
  const other = await createContentProcessingRequest({
    deps,
    payload,
    source: "save-content-entity",
    parentRequestId: running,
  });
  await fail(other.id);

  expect(await save()).toEqual({ fetchingId: running });
  await fail(running);
  expect(await save()).toEqual({ id: failed.id, retried: true });
  expect(await requests()).toEqual([
    { id: running, fetch_status: "failed", fetch_attempts: 1 },
    { id: failed.id, fetch_status: "running", fetch_attempts: 2 },
    { id: other.id, fetch_status: "failed", fetch_attempts: 1 },
  ]);
});

test("a fresh save makes one lookup and one insert", async () => {
  const calls: string[] = [];
  const { createServer, requests } = await setUp(async (input, init) => {
    const request = describeRequest(input, init);
    if (request.includes("/content_processing_requests"))
      calls.push(request.split(" ")[0]);
    return fetch(input, init);
  });
  const id = getId(await createServer().save());
  expect(calls).toEqual(["GET", "POST"]);
  expect(await requests()).toEqual([
    { id, fetch_status: "running", fetch_attempts: 1 },
  ]);
});
