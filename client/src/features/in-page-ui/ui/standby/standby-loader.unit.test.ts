import { describe, expect, it, onTestFinished, vi } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { buildSavedPage } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import type { RegisteredModule } from "@/features/web-extension-rpc/types";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { AUTO_MODE_STORAGE_KEY } from "../../storage/auto-mode-storage";
import {
  getNotice,
  moveToCorner,
  movePointer,
  PAGE_URL,
  pressAlt,
  pressNotice,
  selectText,
  sendKey,
  settle,
  setupHeldStatusRead,
  setupIdlePage,
  setupStandbyPage,
} from "./test-standby-page";

const { signal } = new AbortController();
const LOAD_ERROR = new Error("Failed to fetch dynamically imported module");

const shortcutsOf = (received: { type: string }[]) =>
  received.filter(({ type }) => type === "shortcutTriggered");

const showsNotice = (text: string) =>
  vi.waitFor(() => expect(getNotice()?.textContent).toContain(text));

/** The background still reads the saved page of the first account. */
async function holdFirstCheck() {
  const held = Promise.withResolvers<{
    reached: Promise<unknown>;
    release(): void;
  }>();
  const app = await setupStandbyPage({
    prepare: async (background) => {
      await background.savePage(PAGE_URL);
      // The account is announced before the script listens.
      await background.modules.auth.getCurrentUser(false, {
        refreshIfStale: true,
      });
      held.resolve(background.holdNext("get_personal_page_status"));
    },
  });
  const { reached, release } = await held.promise;
  await reached;
  return { ...app, release };
}

describe("the check of the page", () => {
  it("adds nothing to a page that nobody saved, and loads nothing", async () => {
    const { countAddedElements, starts } = await setupIdlePage();
    window.dispatchEvent(new Event("focus"));
    movePointer(200, 200);
    sendKey("keydown", { code: "KeyA", key: "a" });
    sendKey("keyup", { code: "KeyA", key: "a" });
    await settle();
    expect(starts).toHaveLength(0);
    expect(countAddedElements()).toBe(0);
  });

  it("loads the UI on a saved page, and gives its status once", async () => {
    const { firstUser, starts } = await setupStandbyPage({
      prepare: (app) => app.savePage(PAGE_URL),
    });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    const { takePageStatus, trigger } = starts[0].handoff;
    expect(trigger).toBeUndefined();
    const externalId = getContentIdForUrl(PAGE_URL);
    const params = { userId: firstUser.id, externalId, signal };
    expect(await takePageStatus(params)).toMatchObject({
      unsaved: false,
      noteCount: 1,
    });
    expect(await takePageStatus(params)).toBeUndefined();
  });

  it("does not give the status of another account", async () => {
    const { secondUser, starts } = await setupStandbyPage({
      prepare: (app) => app.savePage(PAGE_URL),
    });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(
      await starts[0].handoff.takePageStatus({
        userId: secondUser.id,
        externalId: getContentIdForUrl(PAGE_URL),
        signal,
      }),
    ).toBeUndefined();
  });

  it("gives a status that comes after the UI took over", async () => {
    const { release, showUi, starts, userId } = await setupHeldStatusRead();
    const status = starts[0].handoff.takePageStatus({
      userId,
      externalId: getContentIdForUrl(PAGE_URL),
      signal,
    });
    showUi();
    release();
    expect(await status).toMatchObject({ unsaved: false, noteCount: 1 });
  });

  it.each<
    [string, NonNullable<Parameters<typeof setupStandbyPage>[0]>["prepare"]]
  >([
    [
      "a permission request waits",
      ({ services }) =>
        services.localStorage.setItem(AUTO_MODE_STORAGE_KEY, "true"),
    ],
    [
      "the background cannot answer",
      ({ services }) => {
        services.localStorage.getItem = () =>
          Promise.reject(new Error("The browser storage does not answer"));
      },
    ],
    [
      "the status cannot be read",
      ({ failRequests }) => failRequests("get_personal_page_status"),
    ],
  ])("loads the UI when %s", async (_reason, prepare) => {
    const { starts } = await setupStandbyPage({ prepare });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  });

  it("checks each page of a single-page site", async () => {
    const { callPage, countChecks, savePage, starts } = await setupIdlePage();
    await callPage("navigation", "handleUrlChanged", [{ url: PAGE_URL }]);
    expect(countChecks()).toBe(1);
    await savePage("https://en.wikipedia.org/wiki/Memex");
    window.history.pushState(null, "", "/wiki/Memex");
    await callPage("navigation", "handleUrlChanged", []);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  });

  it("loads the UI when this page is saved from somewhere else", async () => {
    const { firstUser, modules, starts } = await setupIdlePage();
    const save = (url: string) =>
      modules.pageInteractions.events.emit({
        type: "entityCreated",
        entity: buildSavedPage("page-1", getContentIdForUrl(url)),
      });
    await save("https://en.wikipedia.org/wiki/Memex");
    expect(starts).toHaveLength(0);
    await save(PAGE_URL);
    expect(starts).toHaveLength(1);
    // The status from before the save is old.
    expect(
      await starts[0].handoff.takePageStatus({
        userId: firstUser.id,
        externalId: getContentIdForUrl(PAGE_URL),
        signal,
      }),
    ).toBeUndefined();
  });

  it("follows a logout and a sign-in", async () => {
    const { signIn, signOut, starts } = await setupIdlePage();
    await signOut();
    await settle();
    pressAlt("S");
    selectText();
    moveToCorner();
    await settle();
    expect(starts).toHaveLength(0);
    movePointer(10, 10);
    await signIn();
    await settle();
    pressAlt("S");
    expect(starts).toHaveLength(1);
  });

  it("reads again when another account signs in during the first check", async () => {
    const app = await holdFirstCheck();
    const { countChecks, modules, release, secondUser, starts } = app;
    await app.switchTo(app.second);
    await modules.auth.events.emit({
      type: "authStateChanged",
      user: secondUser,
      hasAuthSession: true,
    });
    release();
    await vi.waitFor(() => expect(countChecks()).toBe(2));
    await app.waitForAnswer();
    expect(starts).toHaveLength(0);
  });

  it("reads once when the start announces the same account", async () => {
    const { countChecks, release, signIn, starts } = await holdFirstCheck();
    await signIn();
    release();
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(countChecks()).toBe(1);
  });

  it("asks again only when a hidden tab shows", async () => {
    const { countChecks, modules } = await setupIdlePage();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    await modules.settings.events.emit({ type: "uninstallCanceled" } as never);
    expect(countChecks()).toBe(1);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(countChecks()).toBe(2);
  });

  it("goes away when the person uninstalls the extension", async () => {
    const { modules, onRemoved, starts } = await setupIdlePage();
    await modules.settings.events.emit({ type: "uninstall" } as never);
    expect(onRemoved).toHaveBeenCalledOnce();
    pressAlt("S");
    expect(starts).toHaveLength(0);
  });
});

describe("the corner", () => {
  it("loads the UI when the pointer comes to the corner, whose button then shows", async () => {
    const { starts } = await setupIdlePage();
    movePointer(200, 200);
    expect(starts).toHaveLength(0);
    moveToCorner();
    moveToCorner();
    expect(starts).toHaveLength(1);
    const { trigger } = starts[0].handoff;
    expect(trigger?.isRevealed()).toBe(true);
    expect(trigger?.release()).toEqual({ hasFocus: false, isSpaceDown: false });
    movePointer(200, 200);
    expect(trigger?.isRevealed()).toBe(false);
  });

  it("sees a pointer that was there before the answer", async () => {
    const { starts } = await setupStandbyPage();
    moveToCorner();
    expect(starts).toHaveLength(0);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  });

  it("follows the place of the button", async () => {
    const { starts } = await setupIdlePage({
      prepare: ({ changeInPageUi }) =>
        changeInPageUi("sidebarTrigger", {
          localConfig: { position: "top", size: "large" },
        }),
    });
    moveToCorner();
    expect(starts).toHaveLength(0);
    movePointer(window.innerWidth - 20, 20);
    expect(starts).toHaveLength(1);
  });

  it("ignores the corner and Tab without the button", async () => {
    const { starts } = await setupIdlePage({
      prepare: ({ changeInPageUi }) =>
        changeInPageUi("sidebarTrigger", { config: { enabled: false } }),
    });
    moveToCorner();
    sendKey("keydown", { code: "Tab", key: "Tab" });
    expect(starts).toHaveLength(0);
  });

  it("loads the UI for Tab, whose next stop can be the button", async () => {
    const { starts } = await setupIdlePage();
    sendKey("keydown", { code: "Tab", key: "Tab" });
    expect(starts).toHaveLength(1);
  });

  it("loads the UI on a device that cannot hover", async () => {
    const { starts } = await setupStandbyPage({ canHover: false });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  });
});

describe("the shortcuts", () => {
  it("saves with the first shortcut, once", async () => {
    const { received, showUi, starts } = await setupIdlePage();
    expect(pressAlt("S").defaultPrevented).toBe(true);
    expect(starts).toHaveLength(1);
    showUi();
    expect(shortcutsOf(received)).toEqual([
      { type: "shortcutTriggered", shortcutId: "savePage" },
    ]);
    // The keys of the UI listen now.
    expect(pressAlt("S").defaultPrevented).toBe(false);
    expect(shortcutsOf(received)).toHaveLength(1);
  });

  it("runs a shortcut that came before the answer of the background", async () => {
    const { received, showUi, starts } = await setupStandbyPage();
    pressAlt("S", { shiftKey: true });
    expect(starts).toHaveLength(0);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    showUi();
    expect(shortcutsOf(received)).toMatchObject([
      { shortcutId: "savePage", shiftKey: true },
    ]);
  });

  it("ignores repeats, scripts, editors and other modifiers", async () => {
    const { starts } = await setupIdlePage();
    const altS = { code: "KeyS", key: "s", altKey: true };
    sendKey("keydown", { ...altS, repeat: true });
    sendKey("keydown", { ...altS, ctrlKey: true });
    sendKey("keydown", { ...altS, altKey: false });
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { ...altS, bubbles: true }),
    );
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    sendKey("keydown", altS, input);
    expect(starts).toHaveLength(0);
  });

  it("does not run a shortcut on the next page", async () => {
    const { received, showUi } = await setupIdlePage();
    pressAlt("S");
    window.history.pushState(null, "", "/wiki/Memex");
    showUi();
    expect(shortcutsOf(received)).toEqual([]);
  });

  it("restores the shortcut selection if other text was selected before handover", async () => {
    const { received, showUi } = await setupIdlePage();
    selectText("First passage");
    pressAlt("H");
    selectText("Second passage");
    showUi();
    expect(shortcutsOf(received)).toMatchObject([
      { shortcutId: "createHighlight" },
    ]);
    expect(window.getSelection()?.toString()).toBe("First passage");
  });

  it("drops a queued highlight shortcut if its selected text node was removed", async () => {
    const { received, showUi } = await setupIdlePage();
    selectText("Vanishing passage");
    const vanishing = [...document.querySelectorAll("p")].at(-1)!;
    pressAlt("H");
    vanishing.remove();
    selectText("Other passage");
    showUi();
    expect(shortcutsOf(received)).toEqual([]);
  });

  it("hides a key from the UI that listens before it takes over", async () => {
    const { starts } = await setupIdlePage();
    pressAlt("S");
    expect(starts).toHaveLength(1);
    const uiKeys: string[] = [];
    const listen = ({ code }: KeyboardEvent) => void uiKeys.push(code);
    window.addEventListener("keydown", listen, true);
    onTestFinished(() => window.removeEventListener("keydown", listen, true));
    pressAlt("S");
    expect(uiKeys).toEqual(["AltLeft"]);
  });

  it("keeps the keys until the person releases a modifier", async () => {
    const { received, showUi } = await setupIdlePage();
    const altS = { code: "KeyS", key: "s", altKey: true };
    sendKey("keydown", { code: "AltLeft", key: "Alt", altKey: true });
    sendKey("keydown", altS);
    showUi();
    sendKey("keyup", altS);
    sendKey("keydown", altS);
    expect(shortcutsOf(received)).toHaveLength(2);
    sendKey("keyup", { code: "AltLeft", key: "Alt" });
    pressAlt("S");
    expect(shortcutsOf(received)).toHaveLength(2);
  });

  it("gives a highlight shortcut to the toolbar at once, and a save to the rest", async () => {
    const { received, showToolbar, showUi, starts } = await setupIdlePage();
    selectText();
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    pressAlt("H");
    showToolbar();
    expect(shortcutsOf(received)).toMatchObject([
      { shortcutId: "createHighlight" },
    ]);
    pressAlt("S");
    pressAlt("H");
    expect(shortcutsOf(received)).toHaveLength(2);
    showUi();
    expect(shortcutsOf(received)).toMatchObject([
      { shortcutId: "createHighlight" },
      { shortcutId: "createHighlight" },
      { shortcutId: "savePage" },
    ]);
  });
});

describe("the calls of the background", () => {
  it("answers whether the page has a script, without the UI", async () => {
    const { callPage, starts } = await setupIdlePage();
    expect(await callPage("lifecycle", "checkLoaded", [])).toEqual({
      status: "loaded",
    });
    await callPage("auth", "setCurrentUserEntitlements", [{}]);
    expect(starts).toHaveLength(0);
  });

  it("answers any other call with the UI that the call loads", async () => {
    const { callPage, showUi, starts } = await setupIdlePage();
    const answer = callPage("ui", "openSidebar", ["notes"]);
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    const openSidebar = vi.fn(async (tab: string) => `opened ${tab}`);
    const ui = new WebExtensionRpcTransport({
      runtimeEvents: starts[0].handoff.runtimeEvents,
    });
    onTestFinished(() => ui.destroy());
    ui.register("ui", { openSidebar } as unknown as RegisteredModule);
    await settle();
    expect(openSidebar).not.toHaveBeenCalled();
    // This connection is older than the handover, and its request comes later.
    const second = callPage("ui", "openSidebar", ["search"]);
    showUi();
    expect(await answer).toBe("opened notes");
    expect(await second).toBe("opened search");
    expect(await callPage("ui", "openSidebar", ["help"])).toBe("opened help");
    expect(openSidebar).toHaveBeenCalledTimes(3);
  });

  it("leaves the page when the background wants to start it again", async () => {
    const { callPage, onRemoved } = await setupIdlePage();
    expect(
      await callPage("lifecycle", "unload", [{ canReinject: true }]),
    ).toEqual({ status: "unloaded" });
    expect(onRemoved).toHaveBeenCalledOnce();
  });

  it("tells the UI of an update that cannot start it again, once it loads", async () => {
    const { callPage, onRemoved, showUi, starts } = await setupIdlePage();
    await callPage("lifecycle", "unload", [{ canReinject: false }]);
    expect(onRemoved).not.toHaveBeenCalled();
    expect(starts).toHaveLength(0);
    moveToCorner();
    const unload = vi.fn(async () => ({ status: "unloaded" }));
    const ui = new WebExtensionRpcTransport({
      runtimeEvents: starts[0].handoff.runtimeEvents,
    });
    onTestFinished(() => ui.destroy());
    ui.register("lifecycle", { unload } as unknown as RegisteredModule);
    showUi();
    await vi.waitFor(() =>
      expect(unload).toHaveBeenCalledExactlyOnceWith({ canReinject: false }),
    );
  });
});

describe("the notices", () => {
  it("keeps the first use through a failed load, and runs it after 'Try again'", async () => {
    const { onResumed, received, reports, showUi, starts } =
      await setupIdlePage();
    pressAlt("S");
    expect(getNotice()).toBeNull();
    starts[0].fail(LOAD_ERROR);
    await showsNotice("Memex could not load.");
    expect(onResumed).toHaveBeenCalledOnce();
    expect(reports).toMatchObject([
      {
        moduleName: "errorHandling",
        args: [{ error: { message: LOAD_ERROR.message } }],
      },
    ]);
    pressNotice("Try again");
    expect(starts).toHaveLength(2);
    expect(getNotice()).toBeNull();
    showUi();
    expect(shortcutsOf(received)).toHaveLength(1);
  });

  it("drops the first use when the person closes the notice, and works again", async () => {
    const { received, showUi, starts } = await setupIdlePage();
    pressAlt("S");
    starts[0].fail(LOAD_ERROR);
    await showsNotice("Memex could not load.");
    pressNotice("Close");
    expect(getNotice()).toBeNull();
    pressAlt("H");
    expect(starts).toHaveLength(2);
    showUi();
    expect(shortcutsOf(received)).toMatchObject([
      { shortcutId: "createHighlight" },
    ]);
  });

  it("shows nothing for a failed load that nobody waits for, but reports it", async () => {
    const { reports, starts } = await setupStandbyPage({
      prepare: (app) => app.savePage(PAGE_URL),
    });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    starts[0].fail(LOAD_ERROR);
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(getNotice()).toBeNull();
  });

  it("does not load again for a pointer that rests in the corner after a failure", async () => {
    const { starts } = await setupIdlePage();
    moveToCorner();
    starts[0].fail(LOAD_ERROR);
    await showsNotice("Memex could not load.");
    moveToCorner();
    expect(starts).toHaveLength(1);
  });

  it("asks for a reload at a use after an update, and stays closed for the pointer", async () => {
    const { disconnectExtension, starts } = await setupIdlePage();
    disconnectExtension();
    expect(getNotice()).toBeNull();
    pressAlt("S");
    await showsNotice("Memex was updated. Reload this tab to use it.");
    pressNotice("Close");
    moveToCorner();
    selectText();
    expect(getNotice()).toBeNull();
    pressAlt("S");
    await showsNotice("Memex was updated.");
    expect(starts).toHaveLength(0);
  });

  it("goes away for the script of a new version", async () => {
    const { disconnectExtension, onRemoved } = await setupIdlePage();
    const replace = () =>
      document.dispatchEvent(new Event("memex-in-page-standby-replaced"));
    replace();
    expect(onRemoved).not.toHaveBeenCalled();
    disconnectExtension();
    replace();
    expect(onRemoved).toHaveBeenCalledOnce();
  });
});

it("goes away when somebody stopped the UI while it started", async () => {
  const { onRemoved, starts } = await setupIdlePage();
  pressAlt("S");
  starts[0].finish();
  await vi.waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
});

it("ignores a late handoff of a load that failed", async () => {
  const { received, showUi, starts } = await setupIdlePage();
  pressAlt("S");
  starts[0].fail(LOAD_ERROR);
  await showsNotice("Memex could not load.");
  pressNotice("Try again");
  showUi(starts[0]);
  expect(received).toEqual([]);
  showUi(starts[1]);
  expect(shortcutsOf(received)).toHaveLength(1);
});
