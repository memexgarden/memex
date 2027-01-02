import { Effect } from "effect";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { PromptTemplateStorageRow } from "@app/common/features/prompt-templates/storage/prompt-templates-storage";
import type { PromptTemplate } from "@app/common/features/prompt-templates/storage/types";
import type { UserDoc } from "@app/common/features/users/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { PromptTemplatesBackgroundRemoteInterface } from "@/features/prompt-templates/logic/types";
import { PromptTemplatesIndexedDbStorage } from "@/features/prompt-templates/storage/prompt-templates-indexed-db-storage";
import { pressAlt, selectText } from "../standby/test-standby-page";
import { createSiteShellGlobalAdapter } from "./site-shell-global-adapter";
import { POST_URL, setupSiteShell } from "./test-site-shell";

const SAVE_REQUEST = { id: "save-1", url: POST_URL };

const POST_DATA_URL = `${POST_URL.replace(/\/$/, "")}.json?sr_detail=1`;

/** Long enough for a bookmark to reach Reddit, which takes some reads. */
const waitForNoRequest = () =>
  new Promise((resolve) => setTimeout(resolve, 100));

const saveEvent = (status: "saving" | "success" | "error") =>
  ({
    type: "showSaveNotification",
    notificationType: "reddit",
    status,
    saveRequest: SAVE_REQUEST,
  }) as unknown as ExtUIEvent;

it("starts with the account, its settings and the status of the page", async () => {
  const shell = await setupSiteShell();
  await shell.waitForPage();
  const { logic } = shell;
  expect(logic.state).toMatchObject({
    loadState: "success",
    user: { id: shell.userId },
    hasAuthSession: true,
    colorTheme: "light",
    pageReadyForStorageOps: true,
  });
  expect(logic.state.saveNotification ?? null).toBeNull();
  const { currentContentEntity, contentEntities } = logic.state;
  expect(contentEntities[currentContentEntity ?? ""]).toMatchObject({
    unsaved: true,
  });
  expect(Object.keys(logic.plugins)).toEqual(["settings"]);
  expect(logic.plugins.settings.state.settings).toBeDefined();
  await vi.waitFor(() => expect(shell.onPageSettings).toHaveBeenCalled());
  expect(shell.onPageNeedsFullRuntime).not.toHaveBeenCalled();
  expect(shell.requests).toEqual([]);
});

it("knows the first prompt of the account and follows its changes", async () => {
  const ids = { a: crypto.randomUUID(), b: crypto.randomUUID() };
  const prompt = (name: "a" | "b", orderPos: number) =>
    ({
      id: ids[name],
      orderPos,
      promptText: `Prompt ${name}`,
    }) as PromptTemplate;
  let prompts!: PromptTemplatesBackgroundRemoteInterface;
  const shell = await setupSiteShell({
    prepare: async (app) => {
      // Node has no IndexedDB, which keeps the prompts on the device.
      const rows = new Map<string, PromptTemplateStorageRow>();
      const mirror = PromptTemplatesIndexedDbStorage.prototype;
      vi.spyOn(mirror, "putRows").mockImplementation((written) =>
        Effect.sync(() => written.forEach((row) => rows.set(row.id, row))),
      );
      vi.spyOn(mirror, "getRowsForUser").mockImplementation((userId) =>
        Effect.sync(
          () =>
            [...rows.values()].filter((row) => row.user_id === userId) as never,
        ),
      );
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      prompts = app.modules.promptTemplates;
      await prompts.savePromptTemplate([prompt("a", 1), prompt("b", 2)]);
    },
  });
  const { logic, userId } = shell;
  const expectPrompt = (text: string) =>
    vi.waitFor(() =>
      expect(logic.state.defaultPrompt).toEqual({ userId, text }),
    );
  await expectPrompt("Prompt a");

  await prompts.savePromptTemplate([prompt("a", 2), prompt("b", 1)]);
  await expectPrompt("Prompt b");
  await prompts.savePromptTemplate([
    prompt("a", 2),
    { ...prompt("b", 1), promptText: "Edited" },
  ]);
  await expectPrompt("Edited");
  await prompts.deletePromptTemplate(ids.b);
  await expectPrompt("Prompt a");

  await shell.signOut();
  expect(logic.state.defaultPrompt).toBeUndefined();
  await shell.signIn();
  await expectPrompt("Prompt a");
});

it("saves a bookmarked post with the logic of the site until its end", async () => {
  const shell = await setupSiteShell();
  shell.bookmarkPost();
  await vi.waitFor(() => expect(shell.askedOfSite).toEqual([POST_DATA_URL]));
  await shell.logic.cleanup();
  shell.bookmarkPost();
  await waitForNoRequest();
  expect(shell.askedOfSite).toHaveLength(1);
});

it("tells that the account did not load, and does not start the full UI for it", async () => {
  const failure = new Error("The account storage is unavailable");
  const shell = await setupSiteShell({
    prepare: ({ webExtAPIs }) => {
      const read = webExtAPIs.storage.local.get.bind(webExtAPIs.storage.local);
      webExtAPIs.storage.local.get = (async (keys: unknown) => {
        if (keys === "memex-auth-current-user-cache-v1") throw failure;
        return read(keys as never);
      }) as typeof webExtAPIs.storage.local.get;
    },
  });
  expect(shell.logic.state).toMatchObject({
    loadState: "error",
    loadError: failure.message,
  });
  expect(shell.reported).toContainEqual({
    context: "site-shell:load-user",
    error: failure,
  });
  await shell.waitForPage();
  expect(shell.onPageNeedsFullRuntime).not.toHaveBeenCalled();
});

it("asks for the full UI on a page with notes of the person", async () => {
  const shell = await setupSiteShell({
    url: "https://arxiv.org/list/cs/new",
    prepare: (app) => app.savePage("https://arxiv.org/list/cs/new"),
  });
  await shell.waitForPage();
  await vi.waitFor(() =>
    expect(shell.onPageNeedsFullRuntime).toHaveBeenCalled(),
  );
});

it("shows how a save goes without the full UI", async () => {
  const { logic, requests, waitForPage } = await setupSiteShell();
  await waitForPage();
  await logic.events.emit(saveEvent("saving"));
  expect(logic.state.saveNotification).toMatchObject({ status: "saving" });
  await logic.events.emit(saveEvent("success"));
  expect(logic.state.saveNotification).toMatchObject({ status: "success" });
  expect(requests).toEqual([]);
});

it.each([
  { type: "sidebarOpen", tab: "chat" },
  { type: "linkedinPostTagPickerRequested" },
  { type: "openFullScreenOverlay", overlayType: "pricing" },
  { type: "shortcutTriggered", shortcutId: "openSidebar" },
] as unknown as ExtUIEvent[])("gives $type to the full UI", async (event) => {
  const { logic, requests } = await setupSiteShell();
  await logic.events.emit(event);
  expect(requests).toEqual([event]);
});

describe("a shortcut from before the page loaded", () => {
  /** Presses keys while the shell still reads the account. */
  const setupEarlyPress = (
    afterPress: () => void = () => {},
    press: () => void = () => pressAlt("N"),
  ) =>
    setupSiteShell({
      prepare: ({ webExtAPIs }) => {
        vi.stubGlobal("Event", window.Event);
        vi.stubGlobal("KeyboardEvent", window.KeyboardEvent);
        const { local } = webExtAPIs.storage;
        const read = local.get.bind(local);
        let isPressed = false;
        local.get = (async (keys: unknown) => {
          if (keys === "memex-auth-current-user-cache-v1" && !isPressed) {
            isPressed = true;
            press();
            afterPress();
          }
          return read(keys as never);
        }) as typeof local.get;
      },
    });

  it("runs once, when the page is ready", async () => {
    const { requests, waitForPage } = await setupEarlyPress();
    await waitForPage();
    expect(requests).toEqual([
      { type: "shortcutTriggered", shortcutId: "showNotes" },
    ]);
    pressAlt("N");
    expect(requests).toHaveLength(2);
  });

  it("runs with the text that was selected, and tells the release", async () => {
    const { carried, requests, waitForPage } = await setupEarlyPress(
      () => selectText("Later passage"),
      () => {
        selectText("Earlier passage");
        pressAlt("H");
      },
    );
    await waitForPage();
    expect(requests).toEqual([
      { type: "shortcutTriggered", shortcutId: "createHighlight" },
    ]);
    expect(window.getSelection()?.toString()).toBe("Earlier passage");
    expect(carried).toMatchObject([
      { type: "standbyInputReplayed", key: { type: "keydown", key: "h" } },
      { type: "standbyInputReplayed", key: { type: "keyup", key: "Alt" } },
    ]);
  });

  it("runs without the text that was selected later", async () => {
    const { requests, waitForPage } = await setupEarlyPress(
      () => selectText("Later passage"),
      () => pressAlt("H"),
    );
    await waitForPage();
    expect(requests).toHaveLength(1);
    expect(window.getSelection()?.toString()).toBe("");
  });

  it("does not run long after the press", async () => {
    const { requests, waitForPage } = await setupEarlyPress(() => {
      const now = performance.now() + 60_000;
      vi.spyOn(performance, "now").mockReturnValue(now);
    });
    await waitForPage();
    expect(requests).toEqual([]);
  });

  it("does not run on the next page of the tab", async () => {
    const { requests, waitForPage } = await setupEarlyPress(() =>
      window.history.pushState({}, "", POST_URL.replace("abc123", "def456")),
    );
    await waitForPage();
    expect(requests).toEqual([]);
    pressAlt("N");
    expect(requests).toHaveLength(1);
  });
});

it("keeps what only the full UI has to hear, and does not load it", async () => {
  const { carried, logic, requests } = await setupSiteShell();
  const event = {
    type: "onboarding_completeSubsteps",
    substepIds: ["save-reddit"],
  } as unknown as ExtUIEvent;
  await logic.events.emit(event);
  expect(carried).toEqual([event]);
  expect(requests).toEqual([]);
});

it("asks for the full UI to save the page, and not when it is saved", async () => {
  const { logic, requests, waitForPage } = await setupSiteShell();
  await waitForPage();
  const { globalLogic } = createSiteShellGlobalAdapter(logic);
  await globalLogic.saveCurrentPage();
  await globalLogic.saveCurrentPage();
  expect(logic.state.optimisticSavedContentEntityIds.size).toBe(1);
  expect(requests).toEqual([{ type: "saveCurrentPage" }]);
});

it("closes the overlay on top, once per key", async () => {
  const { logic } = await setupSiteShell();
  const { closeTopOverlay, globalLogic } = createSiteShellGlobalAdapter(logic);
  const closeMenu = vi.fn(() => globalLogic.unregisterOverlay("menu"));
  const closeTip = vi.fn(() => globalLogic.unregisterOverlay("tip"));
  globalLogic.registerOverlay({ id: "menu", close: closeMenu });
  globalLogic.registerOverlay({ id: "tip", close: closeTip });
  expect(closeTopOverlay()).toBe(true);
  expect(closeTip).toHaveBeenCalledTimes(1);
  expect(closeMenu).not.toHaveBeenCalled();
  expect(closeTopOverlay()).toBe(true);
  expect(closeTopOverlay()).toBe(false);
});

it("runs no shortcut of the earlier account while the next one loads its settings", async () => {
  const shell = await setupSiteShell({
    prepare: () => {
      vi.stubGlobal("Event", window.Event);
      vi.stubGlobal("KeyboardEvent", window.KeyboardEvent);
    },
  });
  const { logic, requests } = shell;
  await shell.waitForPage();
  pressAlt("N");
  expect(requests).toHaveLength(1);

  const { settings } = shell.modules;
  const readSettings = vi
    .spyOn(settings, "getSettings")
    .mockReturnValue(new Promise(() => {}));
  vi.spyOn(settings, "refreshSettings").mockReturnValue(new Promise(() => {}));
  shell.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "another-account" } as UserDoc,
    hasAuthSession: true,
  });
  await vi.waitFor(() => expect(readSettings).toHaveBeenCalled());
  await shell.waitForPage();
  expect(logic.state.user?.id).toBe("another-account");
  pressAlt("N");
  expect(requests).toHaveLength(1);
});

it("shows no data of the account that signed out", async () => {
  const shell = await setupSiteShell();
  await shell.waitForPage();
  await shell.logic.events.emit(saveEvent("success"));
  await shell.signOut();
  expect(shell.logic.state).toMatchObject({
    user: null,
    hasAuthSession: false,
  });
  expect(shell.logic.state.saveNotification?.closing ?? true).toBe(true);
});

it("gives the page and a running save to the full Logic, and keeps its buttons", async () => {
  const shell = await setupSiteShell();
  const { logic, saveEvents, waitForPage } = shell;
  await waitForPage();
  const page = logic.state.currentContentEntity;
  await logic.events.emit(saveEvent("saving"));

  const attached = await Effect.runPromise(logic.takeOver());
  expect(attached).toMatchObject({
    url: POST_URL,
    userId: logic.state.user?.id,
  });
  expect(saveEvents).toEqual([saveEvent("saving")]);
  expect(logic.state).toMatchObject({
    csLoadState: "success",
    currentContentEntity: page,
    loadState: "success",
  });
  // The full Logic shows the message, and the small app only passes it on.
  await logic.events.emit(saveEvent("success"));
  expect(saveEvents).toEqual([saveEvent("saving"), saveEvent("success")]);

  // The button of the site still works.
  shell.bookmarkPost();
  await vi.waitFor(() => expect(shell.askedOfSite).toHaveLength(1));
});

it("takes a message that closes away when the full Logic takes over", async () => {
  const { logic, waitForPage } = await setupSiteShell();
  await waitForPage();
  await logic.events.emit(saveEvent("saving"));
  await logic.events.emit(saveEvent("success"));
  logic.hideSaveNotification();
  expect(logic.state.saveNotification?.closing).toBe(true);
  await Effect.runPromise(logic.takeOver());
  expect(logic.state.saveNotification).toBeUndefined();
});

it("leaves the account and the address to the full Logic", async () => {
  const shell = await setupSiteShell();
  const { logic } = shell;
  await shell.waitForPage();
  await Effect.runPromise(logic.takeOver());
  const { state } = logic;
  await shell.signOut();
  await logic.events.emit({
    type: "page_urlChanged",
    url: "https://www.reddit.com/r/other/",
  });
  expect(logic.state).toBe(state);
});

it("still tells how a running save ends after the app left the page", async () => {
  const shell = await setupSiteShell();
  const { logic, requests, waitForPage } = shell;
  await waitForPage();
  await logic.events.emit(saveEvent("saving"));

  logic.release();
  shell.bookmarkPost();
  await waitForNoRequest();
  expect(shell.askedOfSite).toEqual([]);
  let isSettled = false;
  const settled = logic.waitForPendingSaves().then(() => {
    isSettled = true;
  });
  await logic.events.emit({ type: "sidebarOpen" } as ExtUIEvent);
  expect(requests).toEqual([]);
  expect(isSettled).toBe(false);
  await logic.events.emit(saveEvent("success"));
  await settled;
});

it("stops its listeners at the end", async () => {
  const { logic, requests } = await setupSiteShell();
  await logic.cleanup();
  await logic.events.emit({ type: "sidebarOpen" } as ExtUIEvent);
  expect(requests).toEqual([]);
});
