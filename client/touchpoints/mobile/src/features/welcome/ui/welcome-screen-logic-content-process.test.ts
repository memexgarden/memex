import type { WebViewTerminatedEvent } from "react-native-webview/lib/WebViewTypes";
import { MOBILE_WEBVIEW_READY_MESSAGE_TYPE } from "@app/common/features/mobile-browser/types";
import { setupWelcomeScreenTest } from "./test-welcome-screen-setup";

const SITE = "https://example.com/article";

/** What iOS sends when it ends the process of a web view: no `didCrash`. */
const terminated = {
  nativeEvent: {
    url: SITE,
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    lockIdentifier: 0,
  },
} as unknown as WebViewTerminatedEvent;

type Test = Awaited<ReturnType<typeof setupWelcomeScreenTest>>;
let t: Test;

const reloads = (surface: string) =>
  t.webViewCalls.filter(
    (call) => call.surface === surface && call.method === "reload",
  );

vi.setConfig({ testTimeout: 30_000 });

beforeEach(async () => {
  vi.useFakeTimers();
  t = await setupWelcomeScreenTest();
});
afterEach(async () => {
  await t.logic.cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("WelcomeScreenLogic ended iOS web content process", () => {
  it("reloads the main view, and shows the failure when it ends again at once", () => {
    const captureError = vi.spyOn(t.app.services.errorHandling, "captureError");
    const ready = () =>
      t.sendFromDashboard({
        type: MOBILE_WEBVIEW_READY_MESSAGE_TYPE,
        surface: "dashboard",
      });
    ready();
    expect(t.logic.state.isWebViewLoaded).toBe(true);

    t.viewModel().handleMainWebViewRenderProcessGone(terminated);
    expect(captureError).toHaveBeenCalledExactlyOnceWith(
      new Error("Main WebView render process gone"),
      {
        context: "main-webview:render-process-gone:terminated",
        errorClass: "yellow",
      },
    );
    expect(t.logic.state).toMatchObject({
      isWebViewLoaded: false,
      isMainWebViewLoading: true,
      mainWebViewError: null,
    });
    expect(reloads("main")).toHaveLength(1);

    ready();
    t.viewModel().handleMainWebViewRenderProcessGone(terminated);
    expect(reloads("main")).toHaveLength(1);
    expect(t.logic.state).toMatchObject({
      isWebViewLoaded: false,
      isMainWebViewLoading: false,
      mainWebViewError: {
        description: "The embedded browser process stopped.",
      },
    });
  });

  it("reloads the main view again when the next end comes later", () => {
    t.viewModel().handleMainWebViewRenderProcessGone(terminated);
    vi.advanceTimersByTime(60_000);
    t.viewModel().handleMainWebViewRenderProcessGone(terminated);
    expect(reloads("main")).toHaveLength(2);
    expect(t.logic.state.mainWebViewError).toBeNull();
  });

  it("reloads the website view, and shows the failure when it ends again at once", () => {
    t.openPage(SITE);
    const captureError = vi.spyOn(t.app.services.errorHandling, "captureError");

    t.viewModel().handleChildWebViewRenderProcessGone(terminated);
    expect(captureError).toHaveBeenCalledExactlyOnceWith(
      new Error("Child WebView render process gone"),
      {
        context: "child-webview:render-process-gone:terminated",
        errorClass: "yellow",
      },
    );
    expect(reloads("child")).toHaveLength(1);
    expect(t.logic.state.childWebViewState).toMatchObject({
      url: SITE,
      error: null,
      isLoading: true,
      isRuntimeReady: false,
    });

    t.viewModel().handleChildWebViewRenderProcessGone(terminated);
    expect(reloads("child")).toHaveLength(1);
    expect(t.logic.state.childWebViewState).toMatchObject({
      error: { description: "The embedded browser process stopped." },
      isLoading: false,
      isRuntimeReady: false,
    });
  });

  it("mounts a new sidebar view", () => {
    t.openPage(SITE);
    const captureError = vi.spyOn(t.app.services.errorHandling, "captureError");
    const { sidebarViewReloadKey } = t.logic.state;

    t.viewModel().handleSidebarWebViewRenderProcessGone(terminated);
    expect(captureError).toHaveBeenCalledExactlyOnceWith(
      new Error("Sidebar WebView render process gone"),
      {
        context: "sidebar-view:render-process-gone:terminated",
        errorClass: "yellow",
      },
    );
    expect(t.logic.state.sidebarViewReloadKey).toBe(sidebarViewReloadKey + 1);
  });
});
