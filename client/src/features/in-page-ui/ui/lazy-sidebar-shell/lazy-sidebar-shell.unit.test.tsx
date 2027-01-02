// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type {
  ExtUIEvent,
  SidebarPreloadTarget,
} from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import {
  registerHighlightingTooltipShortcutConsumer,
  unregisterHighlightingTooltipShortcutConsumer,
} from "../highlighting-tooltip/shortcut-consumers";
import type { Props as SidebarProps } from "../sidebar";
import { SidebarLogic } from "../sidebar/sidebar-logic";
import { createSidebar, PAGE_ID, USER_ID } from "../sidebar/test-sidebar";
import { LazySidebarShell } from ".";
import type { FullSidebar, InPageSidebarProps } from "./types";

vi.mock("../sidebar/dashboard-surface", () => ({
  preloadSidebarDashboard: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TAG_IDS = [
  "4e1c0a55-7b0e-4a0a-9a51-0d7d3f0c2b11",
  "4e1c0a55-7b0e-4a0a-9a51-0d7d3f0c2b12",
];

const LightTooltip = () => null;
const FullTooltip = () => null;
const InPageSidebar = () => null;

/** The shell with the real Logic classes, on a saved desktop page. */
async function renderShell(changes: Record<string, unknown> = {}) {
  const sidebar = createSidebar();
  const { events, bgModules, services, emitted } = sidebar;
  const listeners = new Set<() => void>();
  const page = sidebar.globalState.contentEntities[PAGE_ID];
  let state: Record<string, unknown> = {
    ...sidebar.globalState,
    loadState: "success",
    pageReadyForStorageOps: true,
    extensionInvalidated: false,
    currentContentEntity: PAGE_ID,
    contentEntities: { [PAGE_ID]: { ...page, tag_ids: TAG_IDS } },
    optimisticSavedContentEntityIds: new Set(),
    initialPersonalNoteCount: 3,
    user: { id: USER_ID },
    ...changes,
  };
  const setUiCapabilities = vi.fn();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const globalLogic = {
    ...sidebar.globalLogic,
    get state() {
      return state;
    },
    subscribe,
    // The corner button reads the page and its notes from here.
    reader: {
      get state() {
        return state;
      },
      subscribe,
      getExternalCurrentPage: () => null,
    },
    getExternalCurrentPage: () => null,
    setUiCapabilities,
  };
  const light = {
    inPageUi: { HighlightingTooltip: LightTooltip },
  } as unknown as ExtUICapabilities;
  const full = {
    ...sidebar.uiCapabilities,
    inPageUi: { HighlightingTooltip: FullTooltip, Sidebar: InPageSidebar },
  } as unknown as ExtUICapabilities;

  /** The real sidebar Logic, without the surfaces that it opens. */
  function Sidebar(props: SidebarProps) {
    const { state: sidebarState } = useLogic({
      LogicClass: SidebarLogic,
      deps: { services, bgModules, globalLogic, storage: {} } as never,
      inputs: {
        ...sidebar.initialInputs,
        loadState: props.globalLogic.state.loadState,
        uiCapabilities: props.uiCapabilities,
        onInitialized: props.onSidebarReady,
      },
    });
    return <output>{sidebarState.mode}</output>;
  }

  let load = Promise.withResolvers<FullSidebar>();
  const loadSidebar = vi.fn(() => load.promise);
  const preloadSidebar = vi.fn();
  const onSidebarReady = vi.fn();
  const onFullCapabilitiesLoaded = vi.fn();
  const props = {
    events,
    bgModules,
    services,
    globalLogic,
    uiCapabilities: light,
    onSidebarReady,
    onFullCapabilitiesLoaded,
  } as unknown as InPageSidebarProps;
  await act(async () => {
    renderInApp(
      <LazySidebarShell
        {...props}
        loadSidebar={loadSidebar}
        preloadSidebar={preloadSidebar}
      />,
    );
  });
  return {
    ...sidebar,
    loadSidebar,
    preloadSidebar,
    onSidebarReady,
    onFullCapabilitiesLoaded,
    setUiCapabilities,
    trigger: () => screen.queryByRole("button", { name: "Open Memex actions" }),
    mode: () => document.querySelector("output")?.textContent,
    send: (event: ExtUIEvent) => act(() => events.emit(event)),
    finishLoad: () =>
      act(async () => load.resolve({ Sidebar, uiCapabilities: full })),
    failLoad: async () => {
      const failed = load;
      load = Promise.withResolvers();
      await act(async () => failed.reject(new Error("chunk not found")));
    },
    update: (patch: Record<string, unknown>) =>
      act(async () => {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
      }),
    /** What each listener got after this call. */
    recordEvents: () => {
      emitted.length = 0;
      return emitted;
    },
  };
}

it("shows the button with the counts of the page and loads no sidebar", async () => {
  const shell = await renderShell();
  expect(shell.trigger()?.getAttribute("aria-description")).toBe(
    "Notes (3), Tags (2)",
  );
  expect(shell.trigger()?.textContent).toBe("32");
  expect(shell.onSidebarReady).toHaveBeenCalledOnce();
  expect(shell.loadSidebar).not.toHaveBeenCalled();
});

it("opens the actions when the pointer comes to the button", async () => {
  const shell = await renderShell();
  await act(async () => fireEvent.mouseEnter(shell.trigger()!));
  await act(async () => fireEvent.click(shell.trigger()!));
  expect(shell.loadSidebar).toHaveBeenCalledOnce();
  expect(shell.trigger()).not.toBeNull();

  const events = shell.recordEvents();
  await shell.finishLoad();
  expect(shell.mode()).toBe("ribbon");
  expect(events).toEqual([{ type: "sidebarOpen", mode: "ribbon" }]);

  const [capabilities] = shell.setUiCapabilities.mock.lastCall!;
  expect(shell.onFullCapabilitiesLoaded).toHaveBeenCalledWith(capabilities);
  expect(capabilities.dashboard).toBeDefined();
  expect(capabilities.inPageUi.Sidebar).toBeDefined();
  // Another component here would mount the site tools of the page again.
  expect(capabilities.inPageUi.HighlightingTooltip).toBe(LightTooltip);
});

it("opens no actions for a pointer that left before they loaded", async () => {
  const shell = await renderShell();
  await act(async () => fireEvent.mouseEnter(shell.trigger()!));
  await act(async () => fireEvent.mouseLeave(shell.trigger()!));
  await shell.finishLoad();
  expect(shell.mode()).toBe("default");
});

it("gives the requests from before the load to the sidebar in their order", async () => {
  const shell = await renderShell();
  const requests: ExtUIEvent[] = [
    { type: "shortcutTriggered", shortcutId: "savePage" },
    { type: "shortcutTriggered", shortcutId: "askAi" },
    { type: "sidebarOpen", mode: "sidebar", route: "notes", forceOpen: true },
  ];
  for (const request of requests) await shell.send(request);
  await shell.send({
    type: "shortcutTriggered",
    shortcutId: "createHighlight",
  });
  expect(shell.loadSidebar).toHaveBeenCalledOnce();
  expect(shell.globalLogic.savePage).not.toHaveBeenCalled();

  const events = shell.recordEvents();
  await shell.finishLoad();
  // Ask AI adds its own request to open the chat.
  expect(events.filter((event) => requests.includes(event))).toEqual(requests);
  expect(shell.globalLogic.savePage).toHaveBeenCalledOnce();
  expect(shell.mode()).toBe("sidebar");

  // The loaded sidebar listens itself, so the shell repeats nothing.
  await shell.send({ type: "shortcutTriggered", shortcutId: "savePage" });
  expect(shell.globalLogic.savePage).toHaveBeenCalledTimes(2);
});

it("leaves Ask AI about a selection to the tooltip", async () => {
  const shell = await renderShell();
  const tooltip = {
    hasShortcutSelection: () => true,
    isShortcutDocumentFocused: () => true,
    isTopLevelShortcutDocument: () => true,
  };
  registerHighlightingTooltipShortcutConsumer(shell.events, tooltip);
  await shell.send({ type: "shortcutTriggered", shortcutId: "askAi" });
  unregisterHighlightingTooltipShortcutConsumer(shell.events, tooltip);
  expect(shell.loadSidebar).not.toHaveBeenCalled();
});

it("reports a failed load and loads again on the next try", async () => {
  const shell = await renderShell();
  await shell.send({ type: "shortcutTriggered", shortcutId: "savePage" });
  const events = shell.recordEvents();
  await shell.failLoad();
  expect(shell.errorEvents.emitDetached).toHaveBeenCalledExactlyOnceWith({
    type: "captureError",
    error: new Error("chunk not found"),
    options: { context: "lazy-sidebar-shell:load", errorClass: "red" },
  });
  expect(events).toEqual([
    {
      type: "showError",
      errorCategory: "red",
      message: "Failed to load the Memex sidebar. Try again.",
    },
  ]);

  await act(async () => fireEvent.click(shell.trigger()!));
  expect(shell.loadSidebar).toHaveBeenCalledTimes(2);
  await shell.finishLoad();
  expect(shell.mode()).toBe("ribbon");
  expect(shell.globalLogic.savePage).not.toHaveBeenCalled();
});

it("drops the requests of an account that leaves and listens again after the load", async () => {
  const shell = await renderShell();
  await shell.send({ type: "shortcutTriggered", shortcutId: "savePage" });
  await shell.update({ loadState: "running" });
  await shell.send({ type: "sidebarOpen", mode: "sidebar" });
  expect(shell.onSidebarReady).toHaveBeenCalledOnce();
  await shell.update({ loadState: "success" });
  expect(shell.onSidebarReady).toHaveBeenCalledTimes(2);

  await shell.finishLoad();
  expect(shell.mode()).toBe("default");
  expect(shell.globalLogic.savePage).not.toHaveBeenCalled();
});

it.each([
  ["a phone", { isMobile: true }],
  ["a permission request", { showPermissionRequest: true }],
  ["an outdated extension", { extensionInvalidated: true }],
])("loads the sidebar at once for %s", async (_, changes) => {
  const shell = await renderShell(changes);
  expect(shell.loadSidebar).toHaveBeenCalledOnce();
});

it("loads only the code when a person comes near a button of Memex", async () => {
  const shell = await renderShell();
  await shell.send({ type: "sidebarPreloadRequested" });
  expect(shell.preloadSidebar).toHaveBeenCalledExactlyOnceWith(
    shell.bgModules.errorHandling,
    undefined,
  );
  expect(shell.loadSidebar).not.toHaveBeenCalled();
  expect(shell.trigger()).toBeTruthy();

  // The views of a sidebar that is there can still be missing.
  await act(async () => fireEvent.click(shell.trigger()!));
  await shell.finishLoad();
  await shell.send({ type: "sidebarPreloadRequested", target: "notes" });
  expect(shell.preloadSidebar).toHaveBeenCalledTimes(2);
  expect(shell.preloadSidebar).toHaveBeenLastCalledWith(
    shell.bgModules.errorHandling,
    "notes",
  );
});

it.each<[string, ExtUIEvent, SidebarPreloadTarget | undefined]>([
  [
    "the notes shortcut",
    { type: "shortcutTriggered", shortcutId: "showNotes" },
    "notes",
  ],
  [
    "the Ask AI shortcut",
    { type: "shortcutTriggered", shortcutId: "askAi" },
    "chat",
  ],
  [
    "the search shortcut",
    { type: "shortcutTriggered", shortcutId: "search" },
    "search",
  ],
  [
    "the shortcut that opens the search in a tab",
    { type: "shortcutTriggered", shortcutId: "search", shiftKey: true },
    undefined,
  ],
  [
    "the tag shortcut",
    { type: "shortcutTriggered", shortcutId: "addTag" },
    "tags",
  ],
  ["a summary", { type: "sidebarOpen", tab: "summarize" }, "chat"],
  ["a transcript", { type: "sidebarOpen", route: "transcript" }, "transcript"],
  ["a sidebar without a route", { type: "sidebarOpen" }, "search"],
  ["the actions", { type: "sidebarOpen", mode: "ribbon" }, undefined],
  ["the settings", { type: "sidebarOpen", route: "settings" }, undefined],
])("loads the view for %s beside the sidebar", async (_, request, target) => {
  const shell = await renderShell();
  await shell.send(request);
  expect(shell.loadSidebar).toHaveBeenCalledOnce();
  expect(shell.preloadSidebar.mock.calls).toEqual(
    target == null ? [] : [[shell.bgModules.errorHandling, target]],
  );
});

it("loads the sidebar when a person drags an image", async () => {
  const shell = await renderShell();
  const image = document.createElement("img");
  document.body.append(image);
  await act(async () => fireEvent.dragStart(document.body));
  expect(shell.loadSidebar).not.toHaveBeenCalled();
  await act(async () => fireEvent.dragStart(image));
  expect(shell.loadSidebar).toHaveBeenCalledOnce();
  image.remove();
});
