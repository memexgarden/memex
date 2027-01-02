// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "@/features/core/tests";
import { useLogic } from "@/features/core/logic/use-logic";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { createOverlayEnvironmentPortal } from "@/features/core/ui/components/overlay";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import {
  YouTubeInjectionViewLogic,
  type YouTubeInjectionViewInputs,
} from "./youtube-injection-view-logic";
import { lazyToolbarMenuPopup } from "./youtube-lazy-parts";
import { YoutubeToolbarMenu } from "./youtube-toolbar-menu";
import { createInjection, deferred } from "./test-youtube-injection";

type MenuModule = Awaited<ReturnType<typeof lazyToolbarMenuPopup.load>>;

let menuModule: MenuModule;
beforeAll(async () => {
  // jsdom has no media queries, which the menu reads to find a phone.
  window.matchMedia = () => ({ matches: false }) as MediaQueryList;
  menuModule = await lazyToolbarMenuPopup.load();
}, 30_000);

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const viewIdentity = Symbol();
const { youtubeToolbarSession } = createApp().api;

function TestMenu({
  shadowRoot,
  inputs,
  logic,
}: {
  shadowRoot: ShadowRoot;
  inputs: YouTubeInjectionViewInputs;
  logic: YouTubeInjectionLogic;
}) {
  const { logic: viewLogic, state } = useLogic({
    LogicClass: YouTubeInjectionViewLogic,
    deps: { injectionIdentity: viewIdentity, youtubeToolbarSession },
    inputs,
  });
  return createOverlayEnvironmentPortal(
    <YoutubeToolbarMenu
      anchor={state.toolbarMenuAnchor}
      Popup={state.ToolbarMenuPopup}
      isMobileInjection={false}
      logic={logic}
      viewLogic={viewLogic}
      portalContainer={shadowRoot}
    />,
    shadowRoot,
  );
}

/** A menu button whose code comes when the test says so. */
function renderMenu() {
  vi.spyOn(lazyToolbarMenuPopup, "getLoaded").mockReturnValue(null);
  let pending = deferred<MenuModule>();
  const load = vi
    .spyOn(lazyToolbarMenuPopup, "load")
    .mockImplementation(() => pending.promise);
  const { logic, errorEvents, eventsOfType } = createInjection();
  const host = document.createElement("div");
  document.body.append(host);
  const shadowRoot = host.attachShadow({ mode: "open" });
  renderInApp(
    <TestMenu
      shadowRoot={shadowRoot}
      logic={logic}
      inputs={{
        isOnYoutubePage: true,
        isMemexUIReady: true,
        isMobileInjection: false,
        isTimelineAlwaysShown: false,
        syncMountPoints: vi.fn(),
        summarizeVideo: vi.fn(),
        openTranscriptInSidebar: vi.fn(),
        onTimelineStorageError: vi.fn(),
        captureMenuLoadError: logic.captureMenuLoadError,
        showMenuLoadError: logic.showMenuLoadError,
      }}
    />,
  );
  const bar = within(shadowRoot as unknown as HTMLElement);
  return {
    load,
    logic,
    errorEvents,
    eventsOfType,
    bar,
    shadowRoot,
    button: bar.getByRole("button", { name: "Toolbar settings" }),
    finish: () => act(async () => pending.resolve(menuModule)),
    fail: (error: Error) =>
      act(async () => {
        const failed = pending;
        pending = deferred<MenuModule>();
        failed.reject(error);
      }),
  };
}

it("keeps a press that comes before the code, and gives the focus back after the menu", async () => {
  // jsdom tells no focus once the focused menu is gone.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { bar, button, finish, logic, shadowRoot } = renderMenu();
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(bar.queryByRole("menu")).toBeNull();
  await finish();
  const menu = bar.getByRole("menu");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(button.isConnected).toBe(true);
  await waitFor(() =>
    expect(menu.contains(shadowRoot.activeElement)).toBe(true),
  );
  fireEvent.click(bar.getByRole("menuitem", { name: "Hide toolbar" }));
  expect(logic.state.toolbarHiddenForSession).toBe(true);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  await waitFor(() => expect(shadowRoot.activeElement).toBe(button));
});

it.each([
  ["a second press", (button: HTMLElement) => fireEvent.click(button)],
  [
    "Escape",
    (button: HTMLElement) => fireEvent.keyDown(button, { key: "Escape" }),
  ],
  ["a press elsewhere", (button: HTMLElement) => fireEvent.blur(button)],
])("does not open a menu after %s while it loads", async (_, leave) => {
  const { bar, button, finish } = renderMenu();
  fireEvent.click(button);
  leave(button);
  await finish();
  expect(bar.queryByRole("menu")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
});

it.each(["pointerEnter", "pointerDown", "focus"] as const)(
  "loads the menu on %s, so the click opens it at once",
  async (intent) => {
    const { bar, button, finish, load } = renderMenu();
    expect(load).not.toHaveBeenCalled();
    fireEvent[intent](button);
    expect(load).toHaveBeenCalledOnce();
    await finish();
    expect(bar.queryByRole("menu")).toBeNull();
    fireEvent.click(button);
    expect(bar.getByRole("menu")).toBeTruthy();
  },
);

it("closes after a failed load, reports it once, and opens on the next press", async () => {
  const { bar, button, errorEvents, eventsOfType, fail, finish } = renderMenu();
  fireEvent.pointerEnter(button);
  fireEvent.click(button);
  await fail(new Error("The code did not load"));
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(errorEvents.emitDetached).toHaveBeenCalledOnce();
  expect(eventsOfType("showError")).toMatchObject([
    { message: "Memex could not load this. Please try again." },
  ]);
  fireEvent.click(button);
  await finish();
  expect(bar.getByRole("menuitem", { name: "Hide toolbar" })).toBeTruthy();
});

it("captures a failed preload without a message, because nobody pressed", async () => {
  const { button, errorEvents, eventsOfType, fail } = renderMenu();
  fireEvent.pointerEnter(button);
  await fail(new Error("The code did not load"));
  expect(errorEvents.emitDetached).toHaveBeenCalledOnce();
  expect(eventsOfType("showError")).toEqual([]);
});
