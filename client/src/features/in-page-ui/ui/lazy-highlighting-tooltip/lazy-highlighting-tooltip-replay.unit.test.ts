import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { HighlightingTooltipLogic } from "../highlighting-tooltip/logic";
import {
  clearDocument,
  selectText,
} from "../highlighting-tooltip/test-highlighting-tooltip";
import { setupTooltipApp } from "../highlighting-tooltip/test-tooltip-app";
import { LazyHighlightingTooltipLogic } from "./lazy-highlighting-tooltip-logic";
import type { LoadedTooltip } from "./types";

const CREATE_HIGHLIGHT: ExtUIEvent = {
  type: "shortcutTriggered",
  shortcutId: "createHighlight",
};

afterEach(async () => {
  // The selector can reach the database before the replayed save releases the tab.
  await expect
    .poll(() => {
      const event = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })
    .toBe(false);
  clearDocument();
});

async function setupLazyReplay() {
  const app = await setupTooltipApp();
  await app.tooltip.cleanup();
  const load = Promise.withResolvers<LoadedTooltip>();
  const lazy = new LazyHighlightingTooltipLogic({
    bgModules: app.bgModules,
    events: app.globalLogic.events,
    globalLogic: app.globalLogic,
    initialInputs: {
      loadTooltip: () => load.promise,
      needsTooltip: false,
    },
  });
  onTestFinished(() => lazy.cleanup());
  await lazy.initialize();

  let loaded: HighlightingTooltipLogic | null = null;
  const finishLoad = async () => {
    const Dummy = (() => null) as unknown as LoadedTooltip;
    load.resolve(Dummy);
    await vi.waitFor(() => expect(lazy.state.Tooltip).not.toBeNull());
    loaded = new HighlightingTooltipLogic({
      services: app.uiServices,
      storage: {},
      bgModules: app.bgModules,
      globalLogic: app.globalLogic,
      initialInputs: {
        events: lazy.tooltipEvents,
        onListening: lazy.handleLoadedToolbarReady,
      },
    } as never);
    onTestFinished(() => loaded!.cleanup());
    await loaded.initialize();
    return loaded;
  };

  const storedQuotes = async () => {
    const { rows } = await app.sql.query<{ quote: string }>(
      `select e.metadata->>'quote' as quote
       from public.user_content_entities u
       join public.content_entities e on e.id = u.content_id
       where u.user_id = $1 and e.type = 'selector'
       order by e.created_at asc`,
      [app.firstUser.id],
    );
    return rows.map((row) => row.quote);
  };

  const renderedQuotes = () =>
    [...document.querySelectorAll("memex-highlight")].map(
      (mark) => mark.textContent,
    );

  const isTooltipSettingOn = async () =>
    (await app.storedSettings())?.inpageUi?.find(
      ({ id }) => id === "highlightTooltip",
    )?.config?.enabled ?? true;

  return {
    ...app,
    lazy,
    finishLoad,
    storedQuotes,
    renderedQuotes,
    isTooltipSettingOn,
    tooltip: () => loaded!,
  };
}

it("highlights the queued shortcut selection once, even after the page clears it, and persists it", async () => {
  const app = await setupLazyReplay();
  selectText("Hypertext");
  await app.globalLogic.events.emit(CREATE_HIGHLIGHT);
  document.getSelection()!.removeAllRanges();
  expect(app.renderedQuotes()).toEqual([]);

  await app.finishLoad();
  await expect.poll(app.storedQuotes).toEqual(["Hypertext"]);
  expect(app.renderedQuotes()).toEqual(["Hypertext"]);

  selectText("Second passage");
  await app.globalLogic.events.emit(CREATE_HIGHLIGHT);
  await expect.poll(app.storedQuotes).toEqual(["Hypertext", "Second passage"]);
  expect(app.renderedQuotes()).toEqual(["Hypertext", "Second passage"]);
}, 30_000);

it("highlights the text selected at the shortcut, not text selected after it while loading", async () => {
  const app = await setupLazyReplay();
  selectText("Hypertext");
  await app.globalLogic.events.emit(CREATE_HIGHLIGHT);
  selectText("Later selection");

  await app.finishLoad();
  await expect.poll(app.storedQuotes).toEqual(["Hypertext"]);
  expect(app.renderedQuotes()).toEqual(["Hypertext"]);
}, 30_000);

it("highlights nothing when the shortcut selection was removed before load and other text is selected", async () => {
  const app = await setupLazyReplay();
  const { paragraph } = selectText("Hypertext");
  await app.globalLogic.events.emit(CREATE_HIGHLIGHT);
  paragraph.remove();
  selectText("Replacement text");

  await app.finishLoad();
  expect(await app.storedQuotes()).toEqual([]);
  expect(app.renderedQuotes()).toEqual([]);
  expect(await app.isTooltipSettingOn()).toBe(true);
}, 30_000);

it("drops a queued shortcut after navigating to another page without disabling the tooltip", async () => {
  const app = await setupLazyReplay();
  selectText("Hypertext");
  await app.globalLogic.events.emit(CREATE_HIGHLIGHT);
  const page = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  page.happyDOM.setURL("https://example.com/next");
  clearDocument();

  await app.finishLoad();
  expect(await app.storedQuotes()).toEqual([]);
  expect(app.renderedQuotes()).toEqual([]);
  expect(await app.isTooltipSettingOn()).toBe(true);
}, 30_000);

it("creates and renders a highlight from a queued standby toolbar press", async () => {
  const app = await setupLazyReplay();
  const { range } = selectText("Standby selection");
  document.getSelection()!.removeAllRanges();

  await app.globalLogic.events.emit({
    type: "standbyToolbarPressed",
    press: { button: "highlight", shiftKey: false },
    origin: { range, userId: app.firstUser.id },
  });

  await app.finishLoad();
  await expect.poll(app.storedQuotes).toEqual(["Standby selection"]);
  expect(app.renderedQuotes()).toEqual(["Standby selection"]);
}, 30_000);
