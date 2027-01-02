// @vitest-environment jsdom
import { cleanup, fireEvent, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import {
  runOnTestServer,
  setupSharedContentScriptApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { YouTubeInjection } from "./index";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";
import {
  clearDocument,
  createVideoPlayer,
  WATCH_URL,
} from "./test-youtube-injection";
import { MOBILE_SPEED_CONTROL_CONTAINER_ID, REACT_ROOTS } from "./constants";

// Vitest does not build the shadow-root CSS bundles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

runOnTestServer();

afterEach(() => {
  cleanup();
  clearDocument();
  window.sessionStorage.clear();
});

type ContentScript = Awaited<ReturnType<typeof setupSharedContentScriptApp>>;

function openVideo({ logic, uiServices, bgModules, storage }: ContentScript) {
  const player = createVideoPlayer();
  const findPlayer = vi
    .spyOn(uiServices.video, "findFirstVideoPlayer")
    .mockResolvedValue(player);
  findPlayer.mockClear();
  const context = {
    globalLogic: logic,
    globalState: logic.state,
    events: logic.events,
    services: uiServices,
    uiCapabilities: createAppUICapabilities(),
    storage,
    bgModules,
  };
  const view = renderInApp(
    <ThemeProvider theme="light">
      <YouTubeInjection contextOverride={context} viewerSourceUrl={WATCH_URL} />
    </ThemeProvider>,
  );
  return { view, findPlayer };
}

async function openMobileToolbar() {
  const runtime = await setupSharedContentScriptApp({ url: WATCH_URL });
  for (const name of [
    "Node",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLVideoElement",
    "Element",
    "Document",
    "DocumentFragment",
    "ShadowRoot",
    "MutationObserver",
    "ResizeObserver",
    "IntersectionObserver",
    "DOMRect",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "CustomEvent",
    "CSS",
    "SVGElement",
    "NodeFilter",
    "navigator",
  ]) {
    vi.stubGlobal(name, Reflect.get(window, name));
  }
  vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window));
  vi.stubGlobal(
    "requestAnimationFrame",
    window.requestAnimationFrame.bind(window),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    window.cancelAnimationFrame.bind(window),
  );
  window.history.replaceState(null, "", "?mobilePreview=1");
  window.dispatchEvent(new Event("resize"));
  const app = document.createElement("div");
  app.id = "app";
  const player = document.createElement("div");
  player.id = "player-container-id";
  player.className = "player-container sticky-player";
  player.style.top = "44px";
  const header = document.createElement("ytm-mobile-topbar-renderer");
  header.id = "header-bar";
  const content = document.createElement("div");
  content.className = "page-container";
  content.style.display = "grid";
  app.append(header, player, content);
  document.body.append(app);
  const { view } = openVideo(runtime);
  const toolbar = () => document.getElementById(REACT_ROOTS.youtubeInterface);
  // The bar waits for the code of its timeline and its speed slider.
  await waitFor(
    () =>
      expect(
        toolbar()?.shadowRoot?.querySelector('[role="toolbar"]'),
      ).toBeTruthy(),
    { timeout: 20_000 },
  );
  const bar = within(toolbar()!.shadowRoot as unknown as HTMLElement);
  return { runtime, view, bar, header, player, content, toolbar };
}

it("a pointer that rests anywhere on the bar loads the sidebar", async () => {
  const { runtime, bar, toolbar } = await openMobileToolbar();
  const requests = vi.fn();
  runtime.logic.events.listen(({ type }) => {
    if (type === "sidebarPreloadRequested") requests();
  });
  const settings = bar.getByRole("button", { name: "Toolbar settings" });
  fireEvent.pointerEnter(toolbar()!.shadowRoot!.querySelector('[dir="ltr"]')!);
  expect(requests).not.toHaveBeenCalled();
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(1));
  fireEvent.pointerDown(settings);
  expect(requests).toHaveBeenCalledTimes(2);
}, 30_000);

it("shows the timeline and the speed slider in the first frame of the phone bar", async () => {
  const runtime = await openMobileToolbar();
  expect(runtime.bar.getByLabelText("Video timeline")).toBeTruthy();
  const speed = document.getElementById(MOBILE_SPEED_CONTROL_CONTAINER_ID);
  const speedBar = within(speed!.shadowRoot as unknown as HTMLElement);
  expect(speedBar.getByRole("button", { name: "Decrease speed" })).toBeTruthy();
}, 30_000);

it("Hide toolbar restores YouTube controls and scrolling when reopening the video in this tab", async () => {
  const { runtime, view, bar, header, player, content, toolbar } =
    await openMobileToolbar();
  expect(header.style.display).toBe("none");
  expect(content.style.display).toBe("none");
  expect(document.body.style.overflowY).toBe("hidden");
  const settings = bar.getByRole("button", { name: "Toolbar settings" });
  fireEvent.click(settings);
  expect(settings.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(bar.queryByText("Hide toolbar")).toBeTruthy(), {
    timeout: 5000,
  });
  fireEvent.click(bar.getByText("Hide toolbar"));

  const checkRestored = () => {
    expect(header.isConnected).toBe(true);
    expect(header.style.display).toBe("");
    expect(content.isConnected).toBe(true);
    expect(content.style.display).toBe("grid");
    expect(player.style.top).toBe("44px");
    expect(document.body.style.overflowY).toBe("");
    expect(toolbar()).toBeNull();
    expect(
      document.getElementById(MOBILE_SPEED_CONTROL_CONTAINER_ID),
    ).toBeNull();
  };
  await waitFor(checkRestored);
  view.unmount();
  const reopened = openVideo(runtime);
  await waitFor(() => expect(reopened.findPlayer).toHaveBeenCalled());
  checkRestored();
}, 30_000);
