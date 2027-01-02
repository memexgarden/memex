import { expect, it } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE } from "@/features/mobile-browser/types";
import { buildTestEntitlements } from "./test-fixtures/content-script-harness";
import {
  answerOutside,
  runOnTestServer,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";

runOnTestServer();

const NOT_SAVED = "Your links were not saved. Sign in, then add them again.";

/** Gives a save that must not happen the time to start. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/** The page has not loaded the account of the signed-in person yet. */
async function setup({
  credits,
  links = 2,
  visitor,
  isSessionUnreadable,
}: {
  credits?: number;
  links?: number;
  visitor?: boolean;
  isSessionUnreadable?: boolean;
} = {}) {
  const app = await setupSharedReadApp({
    signedOut: true,
    visitor,
    entitlements: {
      ...buildTestEntitlements(),
      ...(credits === undefined ? {} : { usageBalancePaygMicros: credits }),
    },
  });
  const { globalLogic, firstUser, modules, sql } = app;
  if (isSessionUnreadable) {
    const { auth } = app.services;
    const read = auth.getCurrentUser;
    auth.getCurrentUser = async () => {
      auth.getCurrentUser = read;
      throw new Error("offline");
    };
    await withExpectedConsoleCalls({
      expectations: [
        {
          method: "error",
          messageIncludes: "Failed to read current auth user",
        },
      ],
      run: () => modules.auth.initialize(),
    });
  } else {
    await modules.auth.initialize();
  }
  const messages: string[] = [];
  globalLogic.events.listen((event) => {
    if (event.type === "showError") messages.push(event.message);
  });
  const base = `https://example.com/articles/${crypto.randomUUID()}`;
  const urls = Array.from({ length: links }, (_, index) => `${base}/${index}`);
  for (const address of urls) {
    await answerOutside({
      address,
      body: "<html><head><title>Bread</title></head><body><main><p>Page body</p></main></body></html>",
    });
  }
  const read = async <Row>(query: string) =>
    (await sql.query<Row>(query, [firstUser.id])).rows;
  return {
    ...app,
    urls,
    messages,
    /** The saves that the server got from any account. */
    sentSaves: () =>
      app.paths.filter((path) => path === "save-content-entity").length,
    /** Whether the browser asks before the person leaves the page. */
    asksBeforeLeaving: () => {
      const event = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },
    importLinks: (links: string[]) =>
      globalLogic.importDashboardUrls({ urls: links }),
    stored: async () =>
      (
        await read<{ url: string }>(
          `select c.metadata->>'url' as url
             from public.user_content_entities u
             join public.content_entities c on c.id = u.content_id
            where u.user_id = $1 order by url`,
        )
      ).map(({ url }) => url),
    /** What the server knows of each save, also when it refused it. */
    requests: () =>
      read<{ id: string; url: string; status: string }>(
        `select id, original_payload->'data'->>'url' as url,
                overall_status as status
           from public.content_processing_requests
          where user_id = $1 and original_payload->'data'->>'url' is not null
          order by url, created_at`,
      ),
    failedLinks: () => modules.pageInteractions.listFailedUrlInboxEntries(),
    addCredits: () =>
      sql.query(
        "update public.user_profiles set entitlements = $2::jsonb where id = $1",
        [firstUser.id, buildTestEntitlements()],
      ),
    useUpCredits: () =>
      sql.query(
        "update public.user_profiles set entitlements = $2::jsonb where id = $1",
        [
          firstUser.id,
          { ...buildTestEntitlements(), usageBalancePaygMicros: 0 },
        ],
      ),
    rows: () =>
      Object.values(globalLogic.state.pendingSearchEntries).map(
        (entry) => `${entry.url} ${entry.loadState}`,
      ),
    overlay: () => globalLogic.fullScreenOverlayStore.getSnapshot(),
  };
}

it("saves a link that was added before the page knew the account", async () => {
  const app = await setup();
  const accountRead = app.holdNext("memex_get_current_user_boot_bundle");
  const loading = app.globalLogic.refreshGlobalState();
  await accountRead.reached;

  const importing = app.importLinks([app.urls[0]!]);
  await settle();
  expect(app.rows()).toEqual([`${app.urls[0]} running`]);
  expect(app.asksBeforeLeaving()).toBe(true);
  expect(app.sentSaves()).toBe(0);
  accountRead.release();
  await Promise.all([loading, importing]);

  expect(app.sentSaves()).toBe(1);
  expect(await app.stored()).toEqual([app.urls[0]]);
  expect(app.rows()).toEqual([]);
  expect(app.asksBeforeLeaving()).toBe(false);
  expect(app.overlay()).toBeNull();
}, 30_000);

it("keeps a link without credits as a failed save, which works after a top-up", async () => {
  const app = await setup({ credits: 0 });
  await app.globalLogic.refreshGlobalState();
  const [url] = app.urls as [string];

  await expect(app.importLinks([url])).rejects.toMatchObject({
    errorCode: "SAVE_CONTENT_INSUFFICIENT_CREDITS",
  });

  expect(await app.requests()).toMatchObject([{ url, status: "failed" }]);
  expect(app.rows()).toEqual([`${url} error`]);
  expect(app.overlay()).toMatchObject({ type: "out-of-credits" });
  const [failed] = await app.failedLinks();
  expect(failed).toMatchObject({ url });
  expect(await app.stored()).toEqual([]);

  await app.addCredits();
  await app.modules.pageInteractions.retryFailedUrlInboxEntry({
    id: failed!.id,
  });

  expect(await app.stored()).toEqual([url]);
}, 30_000);

it("keeps each of several links without credits as a failed save", async () => {
  const app = await setup({ credits: 0 });
  await app.globalLogic.refreshGlobalState();

  await app.importLinks(app.urls);

  expect(await app.requests()).toMatchObject(
    app.urls.map((url) => ({ url, status: "failed" })),
  );
  expect(app.rows().sort()).toEqual(app.urls.map((url) => `${url} error`));
  expect(app.overlay()).toMatchObject({ type: "out-of-credits" });
  expect((await app.failedLinks()).map(({ url }) => url).sort()).toEqual(
    app.urls,
  );
}, 30_000);

it("keeps the progress of a large import that was added before the page knew the account", async () => {
  const app = await setup({ links: 6 });
  await app.globalLogic.hydrateSaveContentBulkImportProgressFromCache();
  const accountRead = app.holdNext("memex_get_current_user_boot_bundle");
  const loading = app.globalLogic.refreshGlobalState();
  await accountRead.reached;

  const save = app.holdNext("save-content-entity");
  const importing = app.importLinks(app.urls);
  accountRead.release();
  await save.reached;
  // The dashboard reads the stored progress of each account that it shows.
  await app.globalLogic.hydrateSaveContentBulkImportProgressFromCache();
  save.release();
  await Promise.all([loading, importing]);
  await app.globalLogic.hydrateSaveContentBulkImportProgressFromCache();

  const jobs = app.globalLogic.state.saveContentBulkImportProgress?.jobs ?? [];
  const items = jobs.flatMap((job) => job.items);
  expect(items.map((item) => item.url)).toEqual(app.urls);
  const requests = await app.requests();
  expect(items.map((item) => item.processingRequestId)).toEqual(
    requests.map((request) => request.id),
  );
}, 30_000);

it("shows no message about credits after the page closed", async () => {
  const app = await setup({ credits: 0 });
  await app.globalLogic.refreshGlobalState();
  const save = app.holdNext("save-content-entity");
  const [url] = app.urls as [string];

  const importing = app.importLinks([url]);
  await save.reached;
  await app.globalLogic.cleanup();
  save.release();

  await expect(importing).rejects.toMatchObject({
    errorCode: "SAVE_CONTENT_INSUFFICIENT_CREDITS",
  });
  expect(app.overlay()).toBeNull();
}, 30_000);

it("sends nothing when the page closes before it knew the account", async () => {
  const app = await setup();

  const importing = app.importLinks(app.urls);
  await app.globalLogic.cleanup();

  await expect(importing).rejects.toThrow(NOT_SAVED);
  await settle();
  expect(app.sentSaves()).toBe(0);
}, 30_000);

it("sends nothing and says so when nobody is signed in", async () => {
  const app = await setup({ visitor: true });

  const importing = app.importLinks(["no link", ...app.urls]);
  await Promise.all([
    expect(importing).rejects.toThrow(NOT_SAVED),
    app.globalLogic.refreshGlobalState(),
  ]);

  expect(app.sentSaves()).toBe(0);
  expect(app.rows()).toEqual([]);
  expect(app.messages).toEqual([NOT_SAVED]);
}, 30_000);

it("does not show the links of an early import to the next account", async () => {
  const app = await setup({ links: 6 });
  const save = app.holdNext("save-content-entity");

  const ended = Promise.allSettled([app.importLinks(app.urls)]);
  await app.globalLogic.refreshGlobalState();
  await save.reached;
  await app.switchTo(app.second);
  app.globalLogic.acceptAuthenticatedUser(app.secondUser);
  await app.globalLogic.hydrateSaveContentBulkImportProgressFromCache();
  save.release();
  await ended;

  expect(app.rows()).toEqual([]);
  expect(app.globalLogic.state.saveContentBulkImportProgress).toBeNull();
}, 30_000);

/** The person is signed in, but the page has no account to show. */
async function setupWithoutProfile() {
  const app = await setup();
  const repairs = [
    "memex_get_current_user_boot_bundle",
    "memex_get_page_user_profile",
    "user_profiles",
  ].map((read) => app.failRequests(read));
  await app.globalLogic.refreshGlobalState();
  expect(app.globalLogic.state).toMatchObject({
    user: null,
    hasAuthSession: true,
  });
  const importing = app.importLinks(app.urls);
  await settle();
  expect(app.sentSaves()).toBe(0);
  expect(app.rows().sort()).toEqual(app.urls.map((url) => `${url} running`));
  return {
    ...app,
    importing,
    loadAccount: () => {
      for (const repair of repairs) repair();
      return app.globalLogic.refreshGlobalState({ force: true });
    },
  };
}

it("saves waiting links once when a later load finds the account", async () => {
  const app = await setupWithoutProfile();

  await app.loadAccount();
  await app.importing;

  expect(app.sentSaves()).toBe(1);
  expect(await app.stored()).toEqual(app.urls);
  expect(app.rows()).toEqual([]);
  expect(app.messages).not.toContain(NOT_SAVED);
}, 30_000);

it("saves waiting links once when the session of the person is found late", async () => {
  const app = await setup({ isSessionUnreadable: true });
  const importing = app.importLinks(app.urls);

  await app.switchTo(app.first);
  await settle();
  await app.globalLogic.refreshGlobalState();
  await importing;

  expect(app.sentSaves()).toBe(1);
  expect(await app.stored()).toEqual(app.urls);
  expect(app.messages).not.toContain(NOT_SAVED);
}, 30_000);

it.each([
  ["replaces the session", false],
  ["signs in after a sign-out", true],
])(
  "never sends waiting links for another person who %s",
  async (_, signsOut) => {
    const app = await setupWithoutProfile();
    const refused = expect(app.importing).rejects.toThrow(NOT_SAVED);

    if (signsOut) app.globalLogic.clearWebsiteAuthentication();
    await app.switchTo(app.second);
    app.globalLogic.acceptAuthenticatedUser(app.secondUser);
    await app.loadAccount();
    await refused;
    await settle();

    expect(app.globalLogic.state.user?.id).toBe(app.secondUser.id);
    expect(app.sentSaves()).toBe(0);
    expect(app.rows()).toEqual([]);
    expect(app.messages).toContain(NOT_SAVED);
  },
  30_000,
);

it("tells the mobile app to stay open until the last of two imports has ended", async () => {
  const app = await setup();
  await app.globalLogic.refreshGlobalState();
  const reports: boolean[] = [];
  Object.assign(window, {
    ReactNativeWebView: {
      postMessage: (text: string) => {
        const message = JSON.parse(text);
        if (message.type === MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE)
          reports.push(message.hasUnsavedInput);
      },
    },
  });
  const requests = app.holdRequests("POST", ["save-content-entity"]);
  const [first, second] = app.urls as [string, string];

  const saved = app.importLinks([first]);
  await expect.poll(() => requests.length).toBe(1);
  const refused = app.importLinks([second]);
  const failure = refused.then(
    () => null,
    (error: unknown) => error,
  );
  await expect.poll(() => requests.length).toBe(2);
  expect(reports).toEqual([true]);

  requests[0]!.release();
  await saved;
  expect(await app.stored()).toEqual([first]);
  expect(reports).toEqual([true]);

  await app.useUpCredits();
  requests[1]!.release();
  expect(await failure).toMatchObject({
    errorCode: "SAVE_CONTENT_INSUFFICIENT_CREDITS",
  });
  expect(await app.stored()).toEqual([first]);
  expect(reports).toEqual([true, false]);
}, 30_000);
