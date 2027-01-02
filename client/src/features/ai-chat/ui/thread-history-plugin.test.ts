import { describe, expect, it, onTestFinished, vi } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { setupChatAccounts } from "./test-fixtures/ai-chat-accounts-app";

runOnTestServer();

const HISTORY = "list_chat_thread_history";
const DELETE = "delete-content-entity";
const FIRST_PAGE = 10;
const NEXT_PAGE = 20;

/** A chat of an account with stored threads, the newest first. */
async function setup(threadCount: number) {
  const app = await setupChatAccounts();
  const userId = app.first.user.id;
  await app.sql.query(
    `with thread as (
       insert into public.content_entities (user_id, type, metadata, created_at)
       select $1, 'chatThread', '{"title":"A chat","messages":[]}', now() - age * interval '1 minute'
         from generate_series(1, $2::int) age returning id, created_at
     )
     insert into public.user_content_entities (user_id, content_id, created_at)
     select $1, id, created_at from thread`,
    [userId, threadCount],
  );
  const storedIds = async () => {
    const { rows } = await app.sql.query<{ id: string }>(
      "select id from public.content_entities where user_id = $1 and type = 'chatThread' order by created_at desc",
      [userId],
    );
    return rows.map(({ id }) => id);
  };
  // The app opens the chat with its first load.
  const { logic } = await setupLogicTest({ skipInitialization: true }, () =>
    app.openChat(),
  );
  onTestFinished(logic.plugins.confirmation.mountDialog());
  const errors: unknown[] = [];
  app.bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") errors.push(event.options?.context);
  });
  const history = logic.plugins.threadHistory;
  app.paths.length = 0;
  return {
    ...app,
    logic,
    history,
    errors,
    storedIds,
    threadIds: await storedIds(),
    reads: () => app.paths.filter((path) => path === HISTORY).length,
    allChats: () => history.state.sections.allChats,
    shownIds: () => history.state.sections.allChats.threads.map(({ id }) => id),
  };
}

const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });

describe("Chat history paging", { timeout: 40_000 }, () => {
  it.each(["shown", "folded"])(
    "loads the next history page when the last row of a %s section goes",
    async (section) => {
      const app = await setup(FIRST_PAGE + 3);
      const { history, shownIds, threadIds } = app;
      history.reload({});
      await waitFor(() =>
        expect(shownIds()).toEqual(threadIds.slice(0, FIRST_PAGE)),
      );
      if (section === "folded") {
        history.reload({ currentPageContentId: crypto.randomUUID() });
        history.toggleSection("allChats");
        await waitFor(() => expect(app.allChats().loadState).toBe("success"));
        history.toggleSection("allChats");
      }

      for (const id of threadIds.slice(0, FIRST_PAGE)) history.removeThread(id);
      if (section === "folded") {
        expect(shownIds()).toEqual([]);
        history.toggleSection("allChats");
      }

      await waitFor(() =>
        expect(shownIds()).toEqual(threadIds.slice(FIRST_PAGE)),
      );
      expect(app.allChats().hasMore).toBe(false);
    },
  );

  it.each([
    { read: "first", succeeds: true },
    { read: "first", succeeds: false },
    { read: "next", succeeds: true },
    { read: "next", succeeds: false },
  ])(
    "reconciles an older read of the $read page when a deletion succeeds: $succeeds",
    async ({ read, succeeds }) => {
      const app = await setup(FIRST_PAGE + NEXT_PAGE + 1);
      const { history, logic, shownIds, threadIds } = app;
      const server = watchCloudCalls(app);
      const firstIds = threadIds.slice(0, FIRST_PAGE);
      if (read === "next") {
        history.reload({});
        await waitFor(() => expect(shownIds()).toEqual(firstIds));
      }
      // The database answers before the deletion, and the answer arrives later.
      const staleRead = app.holdNext(HISTORY);
      if (read === "first") history.reload({});
      else history.handleRenderedRangeEnd(FIRST_PAGE - 1);
      await staleRead.reached;
      const loadedIds =
        read === "first"
          ? firstIds
          : threadIds.slice(0, FIRST_PAGE + NEXT_PAGE);
      const deletedId = loadedIds.at(-5)!;

      const request = server.holdRequest(DELETE);
      const deleting = logic.deleteThread(deletedId);
      await waitFor(() =>
        expect(logic.plugins.confirmation.state.request).not.toBeNull(),
      );
      logic.plugins.confirmation.confirm();
      await request.reached;
      if (succeeds) request.release();
      else request.fail(new TypeError("Failed to fetch"));
      await deleting;
      expect(logic.state.deleteThreadState).toBe(
        succeeds ? "success" : "error",
      );
      const remaining = threadIds.filter((id) => !succeeds || id !== deletedId);
      expect(await app.storedIds()).toEqual(remaining);
      staleRead.release();

      await waitFor(() =>
        expect(shownIds()).toEqual(
          loadedIds.filter((id) => remaining.includes(id)),
        ),
      );
      expect(app.allChats().hasMore).toBe(true);

      // A read that starts after the deletion shows what the database has.
      history.reload({});
      await waitFor(() =>
        expect(shownIds()).toEqual(remaining.slice(0, FIRST_PAGE)),
      );
    },
  );

  it.each(["refresh", "next page"])(
    "keeps the loaded chats after a failed %s and loads it again on retry",
    async (failing) => {
      const app = await setup(FIRST_PAGE + 3);
      const { history, shownIds, threadIds, reads } = app;
      const firstIds = threadIds.slice(0, FIRST_PAGE);
      history.reload({});
      await waitFor(() => expect(shownIds()).toEqual(firstIds));

      const goOnline = app.failRequests(HISTORY);
      if (failing === "refresh") history.reload({});
      else history.handleRenderedRangeEnd(FIRST_PAGE - 1);
      await waitFor(() =>
        expect(history.state.loadError).toContain("Failed to fetch"),
      );
      expect(shownIds()).toEqual(firstIds);
      expect(app.errors).toContain("Failed to load chat history");

      // The list keeps rendering, which must not repeat the failed read.
      const readCount = reads();
      history.handleRenderedRangeEnd(FIRST_PAGE - 1);
      goOnline();
      history.retry();
      expect(history.state.loadError).toBeNull();
      await waitFor(() => {
        expect(app.allChats()).toMatchObject({
          loadState: "success",
          loadMoreState: failing === "refresh" ? "pristine" : "success",
        });
      });
      expect(shownIds()).toEqual(failing === "refresh" ? firstIds : threadIds);
      expect(reads()).toBe(readCount + 1);
    },
  );
});
