// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://memex.garden/dashboard" }
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import { saveRedditPostEffect } from "./reddit-post-save";

const PERMALINK = "/r/books/comments/1abcde/what_are_you_reading/";
const ENTITY = { id: "reddit-1", type: "reddit" };

function setupSave() {
  const emitted: ExtUIEvent[] = [];
  const pageInteractions = {
    getContentInfoByExternalId: vi.fn(async () => ({ page: null })),
    createPageFromData: vi.fn(async (): Promise<unknown> => ENTITY),
  };
  const captureError = vi.fn();
  const addContentEntitiesToCache = vi.fn();
  const button = new AbortController();
  const save = () =>
    Effect.runPromise(
      saveRedditPostEffect({
        permalink: PERMALINK,
        buttonGone: button.signal,
        tellUi: (tell) =>
          tell({
            events: {
              emitDetached: (event: ExtUIEvent) => emitted.push(event),
            } as never,
            cacheEntities: addContentEntitiesToCache,
          }),
        deps: {
          readSaveAccount: createPageStateAccountReader(() => null),
          redditHttp: {
            getPostDataByPermalink: () => Effect.fail(new Error("Unavailable")),
          },
          bgModules: {
            pageInteractions,
            errorHandling: { events: { emitDetached: captureError } },
          } as never,
        },
      }).pipe(Effect.ignore),
    );
  const saveStatuses = () =>
    emitted.flatMap((event) =>
      event.type === "showSaveNotification" ? [event.status] : [],
    );
  const opensSidebar = () =>
    emitted.some((event) => event.type === "sidebarOpen");
  return {
    save,
    removeButton: () => button.abort(),
    pageInteractions,
    captureError,
    addContentEntitiesToCache,
    saveStatuses,
    opensSidebar,
  };
}

describe("saveRedditPostEffect", () => {
  it("still sends the link when Reddit cannot return its JSON", async () => {
    const setup = setupSave();
    vi.stubGlobal("location", new URL("https://www.reddit.com" + PERMALINK));
    try {
      await setup.save();
      expect(setup.pageInteractions.createPageFromData).toHaveBeenCalledWith({
        data: { url: "https://www.reddit.com" + PERMALINK },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("saves the post and opens the sidebar on a Memex page", async () => {
    const setup = setupSave();
    await setup.save();

    expect(setup.saveStatuses()).toEqual(["saving", "success"]);
    expect(setup.opensSidebar()).toBe(true);
  });

  it("finishes the save after the button leaves the page but opens no sidebar", async () => {
    const setup = setupSave();
    const read = Promise.withResolvers<{ page: null }>();
    setup.pageInteractions.getContentInfoByExternalId.mockReturnValueOnce(
      read.promise,
    );
    const save = setup.save();

    setup.removeButton();
    read.resolve({ page: null });
    await save;

    expect(setup.pageInteractions.createPageFromData).toHaveBeenCalledTimes(1);
    expect(setup.addContentEntitiesToCache).toHaveBeenCalledWith([ENTITY]);
    expect(setup.saveStatuses()).toEqual(["saving", "success"]);
    expect(setup.opensSidebar()).toBe(false);
  });

  it("reports a save that failed after the button left the page", async () => {
    const setup = setupSave();
    const write = Promise.withResolvers<unknown>();
    setup.pageInteractions.createPageFromData.mockReturnValueOnce(
      write.promise,
    );
    const save = setup.save();
    await vi.waitFor(() =>
      expect(setup.pageInteractions.createPageFromData).toHaveBeenCalled(),
    );

    setup.removeButton();
    write.reject(new Error("offline"));
    await save;

    expect(setup.captureError).toHaveBeenCalledTimes(1);
    expect(setup.saveStatuses()).toEqual(["saving", "error"]);
  });
});
