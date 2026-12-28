import { expect, it, vi } from "vitest";
import { AUTO_MODE_STORAGE_KEY } from "../../storage/auto-mode-storage";
import {
  ALT,
  H,
  pressKeys,
  S,
  selectText,
  setupStandby,
} from "./test-in-page-standby";

async function selectWithStandby() {
  const standby = await setupStandby();
  const { logic, starts } = standby;
  await vi.waitFor(() => expect(logic.state.isPageUnsaved).toBe(true));
  await vi.waitFor(() => expect(logic.state.settings).not.toBeNull());
  selectText("Hypertext is text");
  document.dispatchEvent(new Event("selectionchange"));
  await vi.waitFor(() => expect(starts).toHaveLength(1));
  return standby;
}

const shortcuts = (received: { type: string }[]) =>
  received.filter(({ type }) => type === "shortcutTriggered");

it("shows the toolbar before the rest of the UI is there, once", async () => {
  const { logic, received, showToolbar, showUi } = await selectWithStandby();
  showToolbar();
  expect(logic.state).toMatchObject({
    isPersonWaiting: false,
    isUiReady: false,
  });
  // The toolbar follows the page itself now.
  document.dispatchEvent(new Event("mouseup"));
  showUi();
  // It reads the selected text itself.
  expect(received).toEqual([]);
});

it("gives a highlight shortcut to the toolbar at once, and a save to the rest", async () => {
  const { logic, received, showToolbar, showUi } = await selectWithStandby();
  pressKeys(ALT, H);
  showToolbar();
  expect(shortcuts(received)).toMatchObject([
    { shortcutId: "createHighlight" },
  ]);
  pressKeys(ALT, S);
  pressKeys(ALT, H);
  expect(shortcuts(received)).toHaveLength(2);
  expect(logic.state.isPersonWaiting).toBe(true);
  showUi();
  expect(shortcuts(received)).toMatchObject([
    { shortcutId: "createHighlight" },
    { shortcutId: "createHighlight" },
    { shortcutId: "savePage" },
  ]);
});

it("tells the person when the UI fails after its toolbar showed, and shows it again", async () => {
  const { logic, received, showToolbar, starts } = await selectWithStandby();
  showToolbar();
  starts[0].fail(new Error("The in-page UI did not start to listen"));
  await vi.waitFor(() => expect(logic.state.loadUiState).toBe("error"));
  expect(logic.state.isPersonWaiting).toBe(true);
  logic.retry();
  showToolbar();
  expect(logic.state.isPersonWaiting).toBe(false);
  expect(received).toEqual([]);
});

it("starts the UI again for a selection after a restart", async () => {
  const { logic, showToolbar, starts } = await selectWithStandby();
  showToolbar();
  await logic.cleanup();
  await logic.initialize();
  selectText("Links connect the texts");
  document.dispatchEvent(new Event("selectionchange"));
  await vi.waitFor(() => expect(starts).toHaveLength(2));
  // The toolbar of the start script shows again, so nobody has to wait.
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
});

it("keeps the toolbar of a new start when the toolbar of the UI before it comes late", async () => {
  const { logic, starts, toolbar } = await selectWithStandby();
  await logic.cleanup();
  await logic.initialize();
  selectText("Links connect the texts");
  document.dispatchEvent(new Event("selectionchange"));
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  toolbar.remove.mockClear();
  starts[0].handoff.handleToolbarShown();
  expect(toolbar.remove).not.toHaveBeenCalled();
  expect(logic.state.isToolbarShown).toBe(true);
  await vi.waitFor(() => expect(starts).toHaveLength(2));
});

async function setupWithLateSettings() {
  const plan = Promise.withResolvers<void>();
  const standby = await setupStandby({
    prepare: (app) => {
      const storage = app.services.localStorage;
      const get = storage.getItem.bind(storage);
      storage.getItem = async (key) => {
        if (key === AUTO_MODE_STORAGE_KEY) await plan.promise;
        return get(key);
      };
    },
  });
  await vi.waitFor(() => expect(standby.logic.state.isPageUnsaved).toBe(true));
  return { ...standby, finishSettings: plan.resolve };
}

it("starts the UI for text that was selected before the settings were there", async () => {
  const { finishSettings, logic, starts } = await setupWithLateSettings();
  selectText("Hypertext is text");
  document.dispatchEvent(new Event("mouseup"));
  expect(logic.state.settings).toBeNull();
  expect(starts).toHaveLength(0);
  finishSettings();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it.each(["pointerup", "pointercancel"])(
  "waits for the %s of a drag that began before the settings, on a page that stops the mouseup",
  async (end) => {
    const { finishSettings, logic, starts } = await setupWithLateSettings();
    window.dispatchEvent(new Event("pointerdown"));
    selectText("Hypertext is text");
    document.dispatchEvent(new Event("selectionchange"));
    finishSettings();
    await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
    // Longer than a selection has to rest.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(starts).toHaveLength(0);
    window.dispatchEvent(new Event(end));
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  },
);
