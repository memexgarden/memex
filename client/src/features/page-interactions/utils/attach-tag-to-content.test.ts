import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { installExpectedConsoleCallTracker } from "@app/common/features/core/utils/expected-console";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

runOnTestServer();

/** A signed-in account with one saved page and the ID of a tag that is not stored yet. */
async function setup() {
  const app = await setupSharedReadApp();
  const { cloud, first, modules, paths, sql } = app;
  const userId = first.user.id;
  const url = `https://example.com/${crypto.randomUUID()}`;
  const { rows } = await sql.query<{ id: string }>(
    "insert into public.content_entities (type, external_id, metadata) values ('web', $1, jsonb_build_object('url', $1::text)) returning id",
    [url],
  );
  const contentId = rows[0].id;
  await sql.query(
    "insert into public.user_content_entities (user_id, content_id, content_type) values ($1, $2, 'web')",
    [userId, contentId],
  );
  const tagId = crypto.randomUUID();
  const librarySaves: string[] = [];
  cloud.setMockResponse("save-user-library-entry", async () => {
    librarySaves.push(contentId);
    return { ok: true };
  });
  paths.length = 0;
  return {
    ...app,
    librarySaves,
    attach: (name?: string) =>
      modules.pageInteractions.addTagRelationship({
        contentEntityId: contentId,
        tagId,
        name,
        startSaveIfMissing: true,
      }),
    storeTag: () =>
      sql.query(
        "insert into public.user_tags (id, user_id, name) values ($1, $2, 'Baking')",
        [tagId, userId],
      ),
    storedTagIds: async () => {
      const stored = await sql.query<{ tag_id: string }>(
        "select tag_id from public.user_content_entity_tags where user_id = $1 and content_entity_id = $2",
        [userId, contentId],
      );
      return stored.rows.map((row) => row.tag_id);
    },
    tagWrites: () =>
      paths.filter((path) => path === "user_content_entity_tags").length,
    tagId,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps the name of a stored tag that cannot be looked up", async () => {
  const app = await setup();
  await app.storeTag();
  const lookup = app.holdNext("user_tags");
  const outcome = app
    .attach("Cakes")
    .then(() => "attached")
    .catch((error: unknown) => error);
  await lookup.reached;
  lookup.fail(new Error("The connection closed"));

  expect(await outcome).toMatchObject({
    message: expect.stringContaining("The connection closed"),
  });
  const { rows } = await app.sql.query(
    "select name from public.user_tags where id = $1",
    [app.tagId],
  );
  expect(rows).toEqual([{ name: "Baking" }]);
  expect(app.tagWrites()).toBe(0);
}, 30_000);

it("saves the library entry once when the database rejects the first tag write", async () => {
  const consoleCalls = installExpectedConsoleCallTracker([
    {
      method: "error",
      messageIncludes: "user_content_entity_tags_tag_id_fkey",
    },
  ]);
  onTestFinished(() => consoleCalls.restore());
  const app = await setup();
  const rejected = app.holdNext("user_content_entity_tags");
  const outcome = app.attach();
  // The tag is missing, so the foreign key rejects the first write.
  await rejected.reached;
  expect(await app.storedTagIds()).toEqual([]);
  await app.storeTag();
  rejected.release();

  await outcome;

  expect(await app.storedTagIds()).toEqual([app.tagId]);
  expect(app.tagWrites()).toBe(2);
  expect(app.librarySaves).toHaveLength(1);
}, 30_000);

it("does not repeat a stored tag write when its readback fails", async () => {
  const app = await setup();
  await app.storeTag();
  const write = app.holdNext("user_content_entity_tags");
  const outcome = app.attach().catch((error: unknown) => error);
  await write.reached;
  const readback = app.holdNext("get_content_entities");
  write.release();
  await readback.reached;
  readback.fail(new Error("The connection closed"));

  expect(await outcome).toMatchObject({
    message: expect.stringContaining("The connection closed"),
  });

  expect(await app.storedTagIds()).toEqual([app.tagId]);
  expect(app.tagWrites()).toBe(1);
}, 30_000);

it("reports recent tags that cannot be stored, and keeps the tag as saved", async () => {
  const app = await setup();
  await app.storeTag();
  // The message matches a retryable write error, so only the retry scope protects the write.
  const failure = new Error("Content entity not found for id tag-usage");
  vi.spyOn(app.webExtAPIs.storage.local, "set").mockRejectedValue(failure);

  const captureError = vi.spyOn(app.services.errorHandling, "captureError");

  await app.attach();

  expect(captureError.mock.calls).toEqual([
    [
      failure,
      { context: "page-interactions:record-tag-usage", errorClass: "yellow" },
    ],
  ]);

  expect(await app.storedTagIds()).toEqual([app.tagId]);
  expect(app.tagWrites()).toBe(1);
}, 30_000);

it("does not save a tagged page in an account that signs in while its tab is read", async () => {
  const app = await setup();
  const pageSaves: unknown[] = [];
  app.cloud.setMockResponse("save-content-entity", async (input: unknown) => {
    pageSaves.push(input);
    throw new Error("No page save is expected");
  });
  const url = `https://example.com/${crypto.randomUUID()}`;
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(app.webExtAPIs.tabs, "get").mockImplementation((async () => {
    reached.resolve();
    await release.promise;
    return { id: 1, url };
  }) as never);
  const outcome = app.modules.pageInteractions.addTagRelationship
    .call({ rpcContext: { callingTabId: 1 } } as never, {
      contentEntityId: url,
      tagId: app.tagId,
      startSaveIfMissing: true,
    })
    .catch((error: unknown) => error);
  await reached.promise;
  await app.switchTo(app.second);
  release.resolve();

  // The next attempt stops because the account changed.
  expect(await outcome).toMatchObject({
    message:
      "Your account changed. Check which account is signed in, then try again.",
  });
  expect(pageSaves).toEqual([]);
}, 30_000);

it.each([true, false])(
  "saves an unsaved unowned shared-view item by ID through the real save handler before attaching a tag (startSaveIfMissing=%s)",
  async (startSaveIfMissing) => {
    const app = await setupSharedReadApp();
    const tagId = crypto.randomUUID();
    await app.sql.query(
      "insert into public.user_tags (id, user_id, name) values ($1, $2, 'Baking')",
      [tagId, app.first.user.id],
    );
    const sharedItemId = crypto.randomUUID();
    await app.sql.query(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, 'pdf', null, $2, '{"title":"Shared paper","page_count":1}')`,
      [sharedItemId, `shared-${sharedItemId}`],
    );
    await app.sql.query(
      `insert into public.user_content_entities (user_id, content_id, content_type)
       values ($1, $2, 'pdf')`,
      [app.second.user.id, sharedItemId],
    );
    app.answerOnServer("create-view");
    await app.switchTo(app.second);
    const { view } = await app.cloud.callFunction("create-view", {
      title: "Shared papers",
      scope: {
        version: 1,
        expression: { type: "contentType", contentType: "pdf" },
      },
    });
    await app.switchTo(app.first);
    await app.sql.query(
      `with resource as (
         insert into public.shared_resources (owner_user_id, resource_type, view_id, access_mode)
         values ($1, 'view', $2, 'granted')
         returning id
       )
       insert into public.shared_resource_grants (shared_resource_id, grantee_user_id, role)
       select id, $3, 'viewer' from resource`,
      [app.second.user.id, view.id, app.first.user.id],
    );

    const pageSaves: unknown[] = [];
    app.cloud.setMockResponse("save-content-entity", async (input: unknown) => {
      pageSaves.push(input);
      throw new Error("The current browser tab must not be saved");
    });
    vi.spyOn(app.webExtAPIs.tabs, "get").mockResolvedValue({
      id: 1,
      url: "https://unrelated-tab.example/page",
    } as never);

    await app.modules.pageInteractions.addTagRelationship.call(
      { rpcContext: { callingTabId: 1 } } as never,
      {
        contentEntityId: sharedItemId,
        savedId: sharedItemId,
        contentType: "pdf",
        tagId,
        startSaveIfMissing,
      },
    );

    expect(pageSaves).toEqual([]);
    const storedLibrary = await app.sql.query<{ content_id: string }>(
      `select content_id from public.user_content_entities
        where user_id = $1 and content_id = $2`,
      [app.first.user.id, sharedItemId],
    );
    expect(storedLibrary.rows).toEqual([{ content_id: sharedItemId }]);
    const storedTags = await app.sql.query<{ tag_id: string }>(
      `select tag_id from public.user_content_entity_tags
        where user_id = $1 and content_entity_id = $2`,
      [app.first.user.id, sharedItemId],
    );
    expect(storedTags.rows).toEqual([{ tag_id: tagId }]);
  },
  30_000,
);

it("falls back to saving the current tab when a provisional UUID is not stored yet", async () => {
  const app = await setup();
  await app.storeTag();
  const provisionalId = crypto.randomUUID();
  const tabUrl = `https://unsaved-tab.example/${provisionalId}`;
  const librarySaves: string[] = [];
  let savedTabId: string | undefined;

  app.cloud.setMockResponse(
    "save-user-library-entry",
    async (input: { contentEntityId: string }) => {
      librarySaves.push(input.contentEntityId);
      if (!savedTabId) {
        throw Object.assign(new Error("This item cannot be saved"), {
          errorCode: "SAVE_CONTENT_NOT_ALLOWED",
        });
      }
      return { libraryId: crypto.randomUUID(), isNew: false };
    },
  );
  app.cloud.setMockResponse("save-content-entity", async () => {
    const { rows } = await app.sql.query<{ id: string }>(
      `insert into public.content_entities (id, type, user_id, external_id, metadata)
       values ($1, 'web', $2, $3, jsonb_build_object('url', $3::text)) returning id`,
      [provisionalId, app.first.user.id, tabUrl],
    );
    savedTabId = rows[0].id;
    await app.sql.query(
      `insert into public.user_content_entities (user_id, content_id, content_type)
       values ($1, $2, 'web')`,
      [app.first.user.id, savedTabId],
    );
    const entity = {
      id: savedTabId,
      type: "web",
      url: tabUrl,
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    return { entity, entities: [entity], isNew: true };
  });
  vi.spyOn(app.webExtAPIs.tabs, "get").mockResolvedValue({
    id: 1,
    url: tabUrl,
  } as never);

  await app.modules.pageInteractions.addTagRelationship.call(
    { rpcContext: { callingTabId: 1 } } as never,
    {
      contentEntityId: provisionalId,
      savedId: provisionalId,
      url: tabUrl,
      tagId: app.tagId,
      startSaveIfMissing: true,
    },
  );

  expect(savedTabId).toBe(provisionalId);
  expect(librarySaves).toEqual([provisionalId, provisionalId]);
  const storedTags = await app.sql.query<{ tag_id: string }>(
    `select tag_id from public.user_content_entity_tags
      where user_id = $1 and content_entity_id = $2`,
    [app.first.user.id, provisionalId],
  );
  expect(storedTags.rows).toEqual([{ tag_id: app.tagId }]);
}, 30_000);
