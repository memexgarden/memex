import { expect, it } from "vitest";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  answerOutside,
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { createOutbox } from "./test-save-outbox";

runOnTestServer();

const SAVE = "save-content-entity";
const DELETE = "delete-content-entity";
const unreachable = () => new TypeError("Failed to fetch");
const refused = () =>
  new Error("refused", {
    cause: { context: new Response(null, { status: 403 }) },
  });

async function createUrl() {
  const url = `https://example.com/articles/${crypto.randomUUID()}`;
  await answerOutside({
    address: url,
    body: "<html><head><title>A story</title></head><body><main><p>The text of the story.</p></main></body></html>",
  });
  return { data: { url } };
}

/**
 * A page that the server saved although the answer was lost, so its save is
 * still queued. A batch with the same page and another one never arrived.
 */
async function setup() {
  // Node has no IndexedDB, so the real outbox runs in a browser page.
  const outbox = createOutbox();
  const app = await setupSharedReadApp({ localArea: outbox.localArea });
  app.storage.saveOutbox = outbox.storage;
  const { pageInteractions } = app.modules;
  const server = watchCloudCalls(app);
  const [page, other] = [await createUrl(), await createUrl()];
  const batch = { items: [page, other] };

  const answer = server.holdAnswer(SAVE);
  const saving = expect(pageInteractions.saveContentEntity(page)).rejects;
  await answer.reached;
  answer.fail(unreachable());
  await saving.toThrow("Failed to fetch");
  const request = server.holdRequest(SAVE, 2);
  const savingBatch = expect(
    pageInteractions.saveContentEntityBatch(batch),
  ).rejects;
  await request.reached;
  request.fail(unreachable());
  await savingBatch.toThrow("Failed to fetch");

  const storedUrls = async () =>
    (await server.saved(app.firstUser.id)).map(({ metadata }) => metadata.url);
  const queued = async () =>
    (await outbox.rows()).map(({ payload }) => payload as unknown);
  expect(await storedUrls()).toEqual([page.data.url]);
  expect(await queued()).toHaveLength(2);
  const [{ id: pageId }] = await server.saved(app.firstUser.id);
  return {
    page,
    other,
    batch,
    server,
    storedUrls,
    queued,
    deletePage: () => pageInteractions.deletePage({ pageId }),
    replay: () => pageInteractions.replayQueuedSaveRequests(),
  };
}

it("saves only the other page of a batch after the delete of a page", async () => {
  const app = await setup();

  await app.deletePage();

  expect(await app.storedUrls()).toEqual([]);
  expect(await app.queued()).toEqual([{ items: [app.other] }]);
  await app.replay();
  await expect
    .poll(app.storedUrls, { timeout: 10_000 })
    .toEqual([app.other.data.url]);
}, 40_000);

it("queues the saves of a page again when the server refuses its delete", async () => {
  const app = await setup();
  const request = app.server.holdRequest(DELETE);
  const deleting = expect(app.deletePage()).rejects;
  await request.reached;
  expect(await app.queued()).toEqual([{ items: [app.other] }]);
  request.fail(refused());
  await deleting.toThrow("refused");

  const queued = await app.queued();
  expect(queued).toHaveLength(2);
  expect(queued).toEqual(expect.arrayContaining([app.page, app.batch]));
  expect(await app.storedUrls()).toEqual([app.page.data.url]);
}, 40_000);

it("does not bring a page back when the answer of its delete is lost", async () => {
  const app = await setup();
  const answer = app.server.holdAnswer(DELETE);
  const deleting = expect(app.deletePage()).rejects;
  await answer.reached;
  answer.fail(unreachable());
  await deleting.toThrow("Failed to fetch");

  await app.replay();

  await expect
    .poll(app.storedUrls, { timeout: 10_000 })
    .toEqual([app.other.data.url]);
  expect(await app.queued()).toEqual([]);
}, 40_000);
