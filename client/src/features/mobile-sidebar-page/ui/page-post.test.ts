import { readFile } from "node:fs/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  openSidebarView,
  settle,
} from "./test-fixtures/mobile-sidebar-page-harness";

runOnTestServer();

const TIMELINE = "https://x.com/home";
// The recorded answer of X for the public post 20. The test server reads the
// long ID of a newer post as a number and loses its last digits.
const { response } = JSON.parse(
  await readFile(
    new URL(
      "../../../../../server/src/features/twitter/testing/captures/x-oembed-post-20.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const { url: POST_URL, html } = response.body;
const POST_ID = "20";
const POST_TEXT = /<p[^>]*>(.*?)<\/p>/.exec(html)?.[1];

/** The sidebar next to a page, with the real background, server and database. */
async function openSidebarNextTo(url: string) {
  const shared = await setupSharedReadApp();
  const sidebar = await openSidebarView(shared);
  const { app, events, globalLogic } = sidebar;
  app.openPage({ url, documentKey: "document-1" });
  await sidebar.mountSidebar();
  events.length = 0;
  const opened = () => events.filter(({ type }) => type === "sidebarOpen");
  return {
    ...sidebar,
    failRequests: shared.failRequests,
    opened,
    ask: (event: Record<string, unknown>) =>
      app.emitFromPage("content-script", "event", {
        type: "sidebarOpen",
        ...event,
      }),
    waitForReference: async () => {
      await vi.waitFor(() => expect(opened()).toHaveLength(1), {
        timeout: 10_000,
      });
      const [event] = opened() as {
        initEditor?: { "memex-reference"?: { contentId?: string } };
      }[];
      const id = event.initEditor?.["memex-reference"]?.contentId ?? "";
      return { event, entity: globalLogic.state.contentEntities[id] };
    },
    savePost: async () => {
      const { rows } = await shared.sql.query<{ id: string }>(
        "insert into public.content_entities(type,external_id,metadata) values ('twitter',$1,$2) returning id",
        [POST_ID, JSON.stringify({ text: POST_TEXT, url: POST_URL })],
      );
      onTestFinished(async () => {
        await shared.sql.query(
          "delete from public.content_entities where id = $1",
          [rows[0].id],
        );
      });
      await shared.sql.query(
        "insert into public.user_content_entities(user_id,content_id) values ($1,$2)",
        [shared.firstUser.id, rows[0].id],
      );
      return rows[0].id;
    },
    signOut: async () => globalLogic.setCurrentUser(null),
    signInSecondAccount: async () => {
      await shared.switchTo(shared.second);
      globalLogic.acceptAuthenticatedUser(shared.secondUser);
    },
  };
}

it("opens Ask AI with a post of the timeline, and does not run it", async () => {
  const sidebar = await openSidebarNextTo(TIMELINE);

  sidebar.ask({
    tab: "summarize",
    instantExecute: true,
    postReference: { url: POST_URL },
  });
  // The app sends the command of the same tap.
  sidebar.app.runCommand("askAi");

  const { event, entity } = await sidebar.waitForReference();
  expect(event).toEqual({
    type: "sidebarOpen",
    route: "agent-chat",
    tab: "summarize",
    mode: "sidebar",
    forceOpen: true,
    initEditor: { "memex-reference": { contentId: entity.id } },
  });
  expect(entity).toMatchObject({
    type: "twitter",
    external_id: POST_ID,
    url: POST_URL,
    unsaved: true,
  });
}, 30_000);

it("opens Ask AI with the post that the library has", async () => {
  const sidebar = await openSidebarNextTo(TIMELINE);
  const savedId = await sidebar.savePost();

  sidebar.ask({
    tab: "summarize",
    postReference: { url: POST_URL },
    initEditor: { "memex-reference": { contentId: "id-from-the-page" } },
  });

  const { entity } = await sidebar.waitForReference();
  expect(entity).toMatchObject({ external_id: POST_ID, unsaved: false });
  expect([entity.id, (entity as { content_id?: string }).content_id]).toContain(
    savedId,
  );
}, 30_000);

it("opens the notes with the time of a video in the timeline", async () => {
  const sidebar = await openSidebarNextTo(TIMELINE);

  sidebar.ask({
    tab: "notes",
    selectorReferenceRouting: "new-note",
    postReference: { url: POST_URL, startTime: 61.7 },
  });

  const { event, entity } = await sidebar.waitForReference();
  expect(event).toMatchObject({
    route: "notes",
    selectorReferenceRouting: "new-note",
  });
  expect(entity).toMatchObject({
    type: "selector",
    external_id: POST_ID,
    start_time: 61,
  });
  const { target_id: targetId } = entity as { target_id: string };
  expect(sidebar.globalLogic.state.contentEntities[targetId]).toMatchObject({
    type: "twitter",
    external_id: POST_ID,
  });
}, 30_000);

it("says that the post cannot open when its lookup fails, and opens it on the next try", async () => {
  const sidebar = await openSidebarNextTo(TIMELINE);
  const goOnline = sidebar.failRequests("content_entities");
  const ask = () =>
    sidebar.ask({ tab: "summarize", postReference: { url: POST_URL } });

  ask();

  await vi.waitFor(
    () =>
      expect(sidebar.events).toContainEqual({
        type: "showError",
        errorCategory: "red",
        message: "Could not open this post. Please try again.",
      }),
    { timeout: 10_000 },
  );
  expect(sidebar.opened()).toEqual([
    {
      type: "sidebarOpen",
      route: "agent-chat",
      mode: "sidebar",
      forceOpen: true,
    },
  ]);

  goOnline();
  sidebar.events.length = 0;
  ask();

  const { entity } = await sidebar.waitForReference();
  expect(entity).toMatchObject({ external_id: POST_ID, url: POST_URL });
}, 30_000);

it("opens the transcript of a post in the timeline", async () => {
  const sidebar = await openSidebarNextTo(TIMELINE);

  sidebar.ask({
    route: "transcript",
    readerContent: {
      type: "twitter-video-transcript",
      sourceUrl: `${POST_URL}?from=page`,
      title: "A title from the page",
    },
  });
  await settle();
  sidebar.app.runCommand("open");

  expect(sidebar.opened()).toEqual([
    {
      type: "sidebarOpen",
      route: "transcript",
      mode: "sidebar",
      forceOpen: true,
      readerContent: {
        type: "twitter-video-transcript",
        sourceUrl: POST_URL,
      },
    },
  ]);
}, 30_000);

it.each([
  { page: "https://news.example.com/story", post: "https://x.com/a/status/11" },
  { page: TIMELINE, post: "https://news.example.com/a/status/11" },
  { page: TIMELINE, post: "https://x.com.example.com/a/status/11" },
  { page: TIMELINE, post: "https://x.com/a" },
  { page: TIMELINE, post: "https://x.com/a/status/not-a-number" },
])(
  "does not open $post for the page $page",
  async ({ page, post }) => {
    const sidebar = await openSidebarNextTo(page);

    sidebar.ask({ tab: "summarize", postReference: { url: post } });
    sidebar.ask({
      route: "transcript",
      readerContent: { type: "twitter-video-transcript", sourceUrl: post },
    });
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(sidebar.opened()).toEqual([]);
  },
  30_000,
);

it.each([
  {
    change: "the person signs out",
    leave: (sidebar: Awaited<ReturnType<typeof openSidebarNextTo>>) =>
      sidebar.signOut(),
  },
  {
    change: "another account signs in",
    leave: (sidebar: Awaited<ReturnType<typeof openSidebarNextTo>>) =>
      sidebar.signInSecondAccount(),
  },
  {
    change: "the page changes",
    leave: async ({ app }: Awaited<ReturnType<typeof openSidebarNextTo>>) =>
      app.openPage({
        url: "https://news.example.com/story",
        documentKey: "document-2",
      }),
  },
])(
  "does not open the post when $change during the lookup",
  async ({ leave }) => {
    const sidebar = await openSidebarNextTo(TIMELINE);
    const lookup = sidebar.holdNext("content_entities");
    sidebar.ask({ tab: "summarize", postReference: { url: POST_URL } });
    await lookup.reached;

    await leave(sidebar);
    lookup.release();
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(sidebar.opened()).toEqual([]);
  },
  30_000,
);
