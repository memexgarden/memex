/** The database, Storage and all Logic are real. Outside services are doubles. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createBackendStorage } from "../../core/live/backend-storage";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createTestWorkOwnership } from "../../core/tests/test-work-ownership";
import { createTestBackendWorkflows } from "../../core/tests/test-workflows";
import { QdrantSearchStorage } from "../../search/storage/qdrant-search-storage";
import { testQdrantHttp } from "../../search/utils/test-qdrant-http";
import capture from "../../twitter/testing/preview-seeds/oli_tools/tweet-2035654211657240706.json";
import { parseTweetPayload } from "../../twitter/utils/parse-tweet-payload";
import { XSyncStorage } from "../../x-sync/storage/x-sync-storage";
import { saveContentEntity } from "./save-content-entity-logic";

const openQdrant = testQdrantHttp((config) => new QdrantSearchStorage(config));
// A recorded post with a photo and no links, so a save asks no provider for it.
// The tests change only its ID.
const recordedPost = parseTweetPayload(capture, "2035654211657240706");
let database: Awaited<ReturnType<typeof openIsolatedDatabase>>;

beforeAll(async () => {
  database = await openIsolatedDatabase();
}, 60_000);

afterAll(() => database?.close());

/** A post that is stored, but not in the library of the user. */
async function storePost(externalId: string) {
  const { db, query } = database;
  const userId = await database.createUser();
  const contentId = randomUUID();
  const url = `https://x.com/${recordedPost.author_handle}/status/${externalId}`;
  await query(
    `insert into public.content_entities
       (id, type, external_id, lifecycle_status, metadata)
     values ($1, 'twitter', $2, 'indexing-done', $3)`,
    [contentId, externalId, { ...recordedPost, url }],
  );
  const storage = createBackendStorage({
    db,
    initDb: () => undefined,
    getServerTimestamp: Date.now,
    ...database.objects,
    xSync: new XSyncStorage({ db, encryptionKey: "" }),
    searchQdrant: openQdrant().storage,
  });
  const context = {
    db,
    services: {
      ...createTestBackendServices({ db }),
      workOwnership: createTestWorkOwnership(),
    },
    getServerTimestamp: Date.now,
    storage,
  } as unknown as Parameters<typeof createTestBackendWorkflows>[0];
  const tasks: Promise<unknown>[] = [];
  const deps = {
    ...context,
    ...createTestBackendWorkflows(context),
    userId,
    invokeRegisteredFunction: async () => ({ success: true }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void tasks.push(promise),
    },
  } as unknown as FunctionHandlerDeps;
  /** Waits for the work after the response of a save. */
  const settle = async () => {
    while (tasks.length) await Promise.all(tasks.splice(0));
  };
  return { contentId, url, userId, deps, settle };
}

// The first posts on X have an ID of a few digits. The last one is a usual ID.
test.each(["20", "12345", "1254848053"])(
  "finds the stored X post %s and saves it to the library",
  async (externalId) => {
    const { contentId, url, userId, deps, settle } =
      await storePost(externalId);

    await saveContentEntity(
      {
        data: { type: "twitter", external_id: externalId, url },
        skipBilling: true,
      } as never,
      deps,
    );
    await settle();

    expect(
      await database.query(
        `select entry.content_id, content.external_id
           from public.user_content_entities entry
           join public.content_entities content on content.id = entry.content_id
          where entry.user_id = $1`,
        [userId],
      ),
    ).toEqual([{ content_id: contentId, external_id: externalId }]);
    expect(
      await deps.storage.pageInteractions.getContentEntityByExternalId(
        externalId,
        userId,
      ),
    ).toMatchObject({ id: contentId, type: "twitter" });
  },
);

test("still finds a stored profile with a name of a few digits", async () => {
  const { userId, deps } = await storePost("77");
  const profileId = randomUUID();
  await database.query(
    `insert into public.content_entities (id, type, external_id, metadata)
     values ($1, 'twitterProfile', '1234', '{}')`,
    [profileId],
  );

  expect(
    await deps.storage.pageInteractions.getContentEntityByExternalId(
      "1234",
      userId,
    ),
  ).toMatchObject({ id: profileId, type: "twitterProfile" });
});
