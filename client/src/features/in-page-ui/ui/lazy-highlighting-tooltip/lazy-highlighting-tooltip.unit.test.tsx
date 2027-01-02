// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createContextValue,
  ExtUIContext,
  useUIContext,
} from "@/features/core/live/ui/context-provider";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { HighlightingTooltipLogic } from "../highlighting-tooltip/logic";
import { hasShortcutSelection } from "../highlighting-tooltip/shortcut-consumers";
import {
  clearDocument,
  createTooltip,
  keyDown,
  keyUp,
  mouseUp,
  selectText,
  USER_ID,
} from "../highlighting-tooltip/test-highlighting-tooltip";
import { LazyHighlightingTooltip } from ".";
import type { LazyHighlightingTooltipProps, LoadedTooltip } from "./types";

const HIGHLIGHT_ID = "4e1c0a55-7b0e-4a0a-9a51-0d7d3f0c2b11";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 30, 10);
});

afterEach(() => {
  cleanup();
  clearDocument();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

/** The stand-in and the real tooltip Logic, without the view of the toolbar. */
async function renderLazyTooltip(
  props: Partial<LazyHighlightingTooltipProps> = {},
) {
  const page = createTooltip();
  const { services, bgModules, globalLogic, storage } = page.deps;
  const tooltips: HighlightingTooltipLogic[] = [];
  class LoadedLogic extends HighlightingTooltipLogic {
    protected override onInitialize() {
      tooltips.push(this);
      return super.onInitialize();
    }
  }

  const Tooltip: LoadedTooltip = ({ onToolbarReady }) => {
    const { events } = useUIContext();
    useLogic({
      LogicClass: LoadedLogic,
      deps: { services, bgModules, globalLogic, storage } as never,
      inputs: { events, onListening: onToolbarReady } as never,
    });
    return <output />;
  };

  let load = Promise.withResolvers<LoadedTooltip>();
  const loadTooltip = vi.fn(() => load.promise);
  const onToolbarReady = vi.fn();
  const context = createContextValue({
    services,
    bgModules,
    globalLogic,
    events: page.events,
  } as never);
  await act(async () => {
    renderInApp(
      <ExtUIContext.Provider value={context}>
        <LazyHighlightingTooltip
          onToolbarReady={onToolbarReady}
          loadTooltip={loadTooltip}
          {...props}
        />
      </ExtUIContext.Provider>,
    );
  });
  return {
    ...page,
    loadTooltip,
    onToolbarReady,
    tooltip: () => tooltips[0],
    send: (event: ExtUIEvent) => act(() => page.events.emit(event)),
    does: (action: () => void) => act(async () => action()),
    finishLoad: () => act(async () => load.resolve(Tooltip)),
    failLoad: async () => {
      const failed = load;
      load = Promise.withResolvers();
      await act(async () => failed.reject(new Error("chunk not found")));
    },
    isSettingOn: () =>
      page.settingsPlugin.state.settings.inpageUi.find(
        ({ id }) => id === "highlightTooltip",
      )?.config.enabled,
  };
}

/** The document tells about a new selection in a later task. */
const selectionChange = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

const shortcut = (
  shortcutId: "createHighlight" | "askAi" | "search" | "savePage",
): ExtUIEvent => ({ type: "shortcutTriggered", shortcutId });

it("listens at once and loads nothing on a page where nobody selects text", async () => {
  const page = await renderLazyTooltip();
  expect(page.onToolbarReady).toHaveBeenCalledOnce();

  await page.does(() => {
    mouseUp();
    keyDown("a");
    keyUp("a");
    document.dispatchEvent(new Event("selectionchange"));
  });
  await page.send({ type: "page_urlChanged", url: "https://example.com/b" });
  await page.send(shortcut("savePage"));
  await page.send(shortcut("askAi"));
  expect(page.loadTooltip).not.toHaveBeenCalled();
});

it.each(["mouseup", "selectionchange", "keyup", "touchend"])(
  "opens the toolbar for text that is selected at a %s",
  async (type) => {
    const page = await renderLazyTooltip();
    await page.does(() => {
      selectText("Hypertext");
      document.dispatchEvent(new Event(type));
    });
    expect(page.loadTooltip).toHaveBeenCalledOnce();
    await page.finishLoad();
    expect(page.tooltip().state.isOpen).toBe(true);
    expect(page.tooltip().state.selectionRange?.toString()).toBe("Hypertext");
  },
);

it("opens the toolbar for text that was selected before the mount", async () => {
  selectText("Hypertext");
  const page = await renderLazyTooltip();
  await page.finishLoad();
  expect(page.tooltip().state.isOpen).toBe(true);
});

it("leaves text in an editor alone", async () => {
  const page = await renderLazyTooltip();
  await page.does(() => {
    const { paragraph } = selectText("A draft");
    paragraph.className = "memex-editor-wrapper";
    paragraph.tabIndex = -1;
    paragraph.focus();
    mouseUp(paragraph);
  });
  await selectionChange();
  expect(page.loadTooltip).not.toHaveBeenCalled();
});

it("loads at once in the reader", async () => {
  const page = await renderLazyTooltip({ renderMode: "viewer-frame" });
  expect(page.loadTooltip).toHaveBeenCalledOnce();
});

it("opens the toolbar of a highlight that was clicked before the load", async () => {
  const page = await renderLazyTooltip();
  const { range } = selectText("Hypertext");
  document.getSelection()!.removeAllRanges();
  page.highlightAnchoring.selectHighlight.mockReturnValue(range);

  await page.send({ type: "highlightClicked", contentId: HIGHLIGHT_ID });
  expect(page.loadTooltip).toHaveBeenCalledOnce();
  await page.finishLoad();
  await vi.waitFor(() =>
    expect(page.tooltip().state).toMatchObject({
      isOpen: true,
      clickedSelectorId: HIGHLIGHT_ID,
    }),
  );
});

it("gives a waiting shortcut only to the tooltip, because the sidebar had it", async () => {
  const page = await renderLazyTooltip();
  await page.does(() => void selectText("Hypertext"));
  expect(hasShortcutSelection(page.events)).toBe(true);
  await page.send(shortcut("search"));
  await page.finishLoad();
  await vi.waitFor(() =>
    expect(page.eventsOfType("sidebarOpen")).toEqual([
      { type: "sidebarOpen", tab: "search", searchQuery: "Hypertext" },
    ]),
  );
  expect(page.eventsOfType("shortcutTriggered")).toHaveLength(1);
});

it("starts the highlight mode for two presses of the shortcut with Alt down", async () => {
  const page = await renderLazyTooltip();
  await page.does(() => void keyDown("Alt", { altKey: true }));
  await page.send(shortcut("createHighlight"));
  await page.finishLoad();
  expect(page.isSettingOn()).toBe(true);
  expect(page.tooltip().state.isAutoHighlightActive).toBe(false);

  await page.send(shortcut("createHighlight"));
  expect(page.tooltip().state.isAutoHighlightActive).toBe(true);
});

it("starts auto-highlight from a replayed Alt+H keydown without a prior Alt keydown", async () => {
  const page = await renderLazyTooltip();
  await page.send({
    type: "standbyInputReplayed",
    key: new KeyboardEvent("keydown", {
      code: "KeyH",
      key: "h",
      altKey: true,
    }),
  });
  await page.send(shortcut("createHighlight"));
  await page.finishLoad();
  expect(page.isSettingOn()).toBe(true);
  expect(page.tooltip().state.isAutoHighlightActive).toBe(false);

  await page.send(shortcut("createHighlight"));
  expect(page.tooltip().state.isAutoHighlightActive).toBe(true);
});

it("toggles the tooltip setting on a single replayed Alt+H followed by Alt keyup", async () => {
  const page = await renderLazyTooltip();
  await page.send({
    type: "standbyInputReplayed",
    key: new KeyboardEvent("keydown", {
      code: "KeyH",
      key: "h",
      altKey: true,
    }),
  });
  await page.send(shortcut("createHighlight"));
  await page.send({
    type: "standbyInputReplayed",
    key: new KeyboardEvent("keyup", { code: "AltLeft", key: "Alt" }),
  });
  await page.finishLoad();
  await vi.waitFor(() => expect(page.isSettingOn()).toBe(false));
  expect(page.tooltip().state.isAutoHighlightActive).toBe(false);
});

it("starts the highlight mode that the sidebar asks for", async () => {
  const page = await renderLazyTooltip();
  await page.send({ type: "autoHighlightModeToggleRequested" });
  await page.finishLoad();
  expect(page.tooltip().state.isAutoHighlightActive).toBe(true);
});

it("keeps the toolbar closed after Escape, until somebody selects other text", async () => {
  const release = vi.fn(() => null);
  const page = await renderLazyTooltip({ onToolbarShown: release });
  await page.does(() => void selectText("Hypertext"));
  await selectionChange();
  expect(release).not.toHaveBeenCalled();
  await page.does(() => void keyDown("Escape"));
  expect(release).toHaveBeenCalledOnce();
  await page.finishLoad();
  expect(page.tooltip().state.isOpen).toBe(false);

  cleanup();
  const other = await renderLazyTooltip();
  await other.does(() => void keyDown("Escape"));
  await other.does(() => void selectText("Text"));
  await selectionChange();
  await other.finishLoad();
  expect(other.tooltip().state.isOpen).toBe(true);
});

it("keeps the toolbar off that the person turned off before the UI came", async () => {
  const page = await renderLazyTooltip();
  await page.send({ type: "standbyToolbarTurnedOff" });
  expect(page.loadTooltip).not.toHaveBeenCalled();
  await page.does(() => {
    selectText("Hypertext");
    mouseUp();
  });
  await page.finishLoad();
  expect(page.tooltip().state).toMatchObject({
    isOpen: false,
    isDisabledForSession: true,
  });
});

it("reports a failed load once for the same text and loads again for other text", async () => {
  const release = vi.fn(() => null);
  const page = await renderLazyTooltip({ onToolbarShown: release });
  await page.does(() => void selectText("Hypertext"));
  await page.send(shortcut("createHighlight"));
  await page.failLoad();
  expect(release).toHaveBeenCalledOnce();
  await page.does(() => mouseUp());
  expect(page.loadTooltip).toHaveBeenCalledOnce();
  expect(page.errorEvents.emitDetached).toHaveBeenCalledExactlyOnceWith({
    type: "captureError",
    error: new Error("chunk not found"),
    options: { context: "lazy-highlighting-tooltip:load", errorClass: "red" },
  });
  expect(page.eventsOfType("showError")).toHaveLength(1);

  await page.does(() => {
    selectText("Text");
    mouseUp();
  });
  expect(page.loadTooltip).toHaveBeenCalledTimes(2);
  await page.finishLoad();
  expect(page.tooltip().state.isOpen).toBe(true);
  expect(page.tooltip().state.selectionRange?.toString()).toBe("Text");
});
