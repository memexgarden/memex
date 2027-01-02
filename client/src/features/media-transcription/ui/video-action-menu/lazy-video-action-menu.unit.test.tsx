// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import {
  createContextValue,
  ExtUIContext,
} from "@/features/core/live/ui/context-provider";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay/context";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { VideoActionMenu } from ".";
import { holdVideoMenuUse } from "./hold-video-menu-requests";
import { LazyVideoActionMenu } from "./lazy-video-action-menu";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function renderLazyMenu({
  events = new EventEmitter<ExtUIEvent>(),
  takeHeldUse,
}: {
  events?: EventEmitter<ExtUIEvent>;
  takeHeldUse?: ReturnType<typeof holdVideoMenuUse>;
} = {}) {
  const reports: unknown[] = [];
  const errorHandling = { events: new EventEmitter() };
  errorHandling.events.listen((event) => void reports.push(event));
  const context = createContextValue({
    events,
    bgModules: { errorHandling },
  } as never);
  let load = Promise.withResolvers<typeof VideoActionMenu>();
  const loadMenu = vi.fn(() => load.promise);
  await act(async () => {
    renderInApp(
      <ExtUIContext.Provider value={context}>
        <OverlayEnvironmentProvider anchor={document.body}>
          <LazyVideoActionMenu loadMenu={loadMenu} takeHeldUse={takeHeldUse} />
        </OverlayEnvironmentProvider>
      </ExtUIContext.Provider>,
    );
  });
  const addButton = () =>
    document.body.appendChild(document.createElement("button"));
  const request = (targetElement: HTMLElement, startTime = 5) =>
    events.emitDetached({
      type: "videoActionMenuRequested",
      targetElement,
      startTime,
    });
  return {
    loadMenu,
    reports,
    addButton,
    preload: () =>
      act(async () => events.emitDetached({ type: "sidebarPreloadRequested" })),
    request,
    tap: (targetElement: HTMLElement, startTime?: number) =>
      act(async () => request(targetElement, startTime)),
    finishLoad: (Menu: typeof VideoActionMenu = VideoActionMenu) =>
      act(async () => load.resolve(Menu)),
    failLoad: async () => {
      const failed = load;
      load = Promise.withResolvers();
      await act(async () => failed.reject(new Error("chunk not found")));
    },
  };
}

const menu = () => screen.queryByRole("menu");

it("opens the menu for one tap from before it loaded", async () => {
  const { addButton, tap, finishLoad } = await renderLazyMenu();
  await tap(addButton(), 65);
  await finishLoad();
  expect(menu()?.textContent).toContain("1:05");
});

it("opens the menu for a press from before the component", async () => {
  const events = new EventEmitter<ExtUIEvent>();
  const takeHeldUse = holdVideoMenuUse(events);
  events.emitDetached({
    type: "videoActionMenuRequested",
    targetElement: document.body.appendChild(document.createElement("button")),
    startTime: 65,
  });
  const { finishLoad, loadMenu } = await renderLazyMenu({
    events,
    takeHeldUse,
  });
  expect(loadMenu).toHaveBeenCalledOnce();
  await finishLoad();
  expect(menu()?.textContent).toContain("1:05");
});

it("loads the menu for a pointer that rested before the component", async () => {
  const events = new EventEmitter<ExtUIEvent>();
  const takeHeldUse = holdVideoMenuUse(events);
  events.emitDetached({ type: "sidebarPreloadRequested" });
  const { finishLoad, loadMenu } = await renderLazyMenu({
    events,
    takeHeldUse,
  });
  expect(loadMenu).toHaveBeenCalledOnce();
  await finishLoad();
  expect(menu()).toBeNull();
});

it("loads the menu before the tap when the pointer rests on Memex", async () => {
  const { addButton, preload, tap, finishLoad, loadMenu } =
    await renderLazyMenu();
  await preload();
  expect(loadMenu).toHaveBeenCalledOnce();
  await finishLoad();
  expect(menu()).toBeNull();

  await tap(addButton());
  expect(menu()).not.toBeNull();
  expect(loadMenu).toHaveBeenCalledOnce();
});

it("keeps the menu closed for two taps on the same button while it loads", async () => {
  const { addButton, tap, finishLoad, loadMenu } = await renderLazyMenu();
  const button = addButton();
  await tap(button);
  await tap(button);
  await finishLoad();
  expect(loadMenu).toHaveBeenCalledOnce();
  expect(menu()).toBeNull();

  await tap(button);
  expect(menu()).not.toBeNull();
});

it("loses no tap from between the load and the start of the menu", async () => {
  const { addButton, tap, request, finishLoad } = await renderLazyMenu();
  const button = addButton();
  await tap(button);
  let hasTapped = false;
  const tapAtFirstRender = () => {
    if (!hasTapped) request(button);
    hasTapped = true;
  };
  await finishLoad((props) => {
    // The menu is there, but its Logic does not listen before the commit.
    tapAtFirstRender();
    return <VideoActionMenu {...props} />;
  });
  expect(hasTapped).toBe(true);
  expect(menu()).toBeNull();
});

it("opens the menu at the next tap after a failed load", async () => {
  const { addButton, tap, failLoad, finishLoad, reports } =
    await renderLazyMenu();
  const button = addButton();
  await tap(button);
  await failLoad();
  expect(reports).toMatchObject([
    { type: "captureError", options: { context: "video-action-menu:load" } },
  ]);
  await tap(button);
  await finishLoad();
  expect(menu()).not.toBeNull();
});

it("loads the view of the item that the pointer rests on", async () => {
  const events = new EventEmitter<ExtUIEvent>();
  const { addButton, tap, finishLoad } = await renderLazyMenu({ events });
  await tap(addButton());
  await finishLoad();
  const targets: unknown[] = [];
  events.listen((event) => {
    if (event.type === "sidebarPreloadRequested") targets.push(event.target);
  });
  fireEvent.pointerDown(screen.getByRole("menuitem", { name: /note/i }));
  fireEvent.pointerDown(screen.getByRole("menuitem", { name: "Summarize" }));
  expect(targets).toEqual(["notes", "chat"]);
});
