import { webViewMessage } from "../../test-welcome-screen-setup";
import {
  SavedPageRendererLogic,
  type SavedPageRendererInputs,
} from "./saved-page-renderer-logic";
import type { WebViewNavigationEvent } from "react-native-webview/lib/WebViewTypes";
import {
  MOBILE_SAVED_PAGE_PATH,
  MOBILE_SAVED_PAGE_READY_MESSAGE_TYPE,
} from "@app/common/features/mobile-saved-page/types";
import { setupMobileAppTest } from "~/features/core/tests/setup";

const PAGE = `http://127.0.0.1:3000${MOBILE_SAVED_PAGE_PATH}`;
vi.setConfig({ testTimeout: 30_000 });

async function setup() {
  const app = await setupMobileAppTest({});
  const injectJavaScript = vi.fn();
  const captureError = vi.spyOn(app.services.errorHandling, "captureError");
  const onBack = vi.fn(async () => {});
  const inputs = {
    webViewRef: { current: { injectJavaScript } },
    pageUrl: PAGE,
    screenId: "share-1",
    themeVariant: "light",
    processingRequestId: null,
    saveError: null,
    signInRequired: false,
    saveQueue: { items: [], error: null },
    readerReady: false,
    readerError: null,
    canAnnotate: true,
  } as unknown as SavedPageRendererInputs;
  const logic = new SavedPageRendererLogic({
    savedPage: app.background.savedPage,
    errorHandling: app.services.errorHandling,
    host: { onBack } as never,
    initialInputs: inputs,
  });
  await logic.initialize();
  const load = () => {
    logic.handleLoadStart({
      nativeEvent: { url: PAGE },
    } as unknown as WebViewNavigationEvent);
    logic.handleMessage(
      webViewMessage(PAGE, { type: MOBILE_SAVED_PAGE_READY_MESSAGE_TYPE }),
    );
  };
  const present = (screenId: string | null) =>
    logic.receiveInputs({ ...inputs, screenId });
  return { logic, injectJavaScript, captureError, load, onBack, present };
}

it.each([
  ["terminated", {}],
  ["crash", { didCrash: true }],
  ["killed", { didCrash: false }],
])(
  "mounts a new saved page after its process is gone (%s) and sends it the state",
  async (reason, nativeEvent) => {
    const { logic, injectJavaScript, captureError, load } = await setup();
    load();
    expect(injectJavaScript).toHaveBeenCalledTimes(1);

    logic.handleProcessGone({ nativeEvent } as never);
    expect(captureError).toHaveBeenCalledExactlyOnceWith(
      new Error("Saved page WebView render process gone"),
      {
        context: `saved-page:render-process-gone:${reason}`,
        errorClass: "yellow",
      },
    );
    expect(logic.state.webViewKey).toBe(1);
    // The dead page gets no messages.
    logic.sendBack();
    expect(injectJavaScript).toHaveBeenCalledTimes(1);

    load();
    expect(injectJavaScript).toHaveBeenCalledTimes(2);
    expect(String(injectJavaScript.mock.calls[1])).toContain("share-1");
    await logic.cleanup();
  },
);

const terminated = { nativeEvent: {} } as never;

it("closes the saved page when its process ends again within a minute, and shows a new one for the next share", async () => {
  vi.useFakeTimers();
  const { logic, captureError, onBack, present } = await setup();
  logic.handleProcessGone(terminated);
  logic.handleProcessGone(terminated);
  expect(logic.state.webViewKey).toBe(1);
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(captureError).toHaveBeenCalledTimes(2);

  present(null);
  expect(logic.state.webViewKey).toBe(1);
  present("share-2");
  expect(logic.state.webViewKey).toBe(2);
  await logic.cleanup();
  vi.useRealTimers();
});

it("mounts a new saved page again after a minute", async () => {
  vi.useFakeTimers();
  const { logic, onBack } = await setup();
  logic.handleProcessGone(terminated);
  vi.advanceTimersByTime(60_000);
  logic.handleProcessGone(terminated);
  expect(logic.state.webViewKey).toBe(2);
  expect(onBack).not.toHaveBeenCalled();
  await logic.cleanup();
  vi.useRealTimers();
});

it("does not go back when a hidden saved page ends again", async () => {
  const { logic, onBack, present } = await setup();
  present(null);
  logic.handleProcessGone(terminated);
  logic.handleProcessGone(terminated);
  expect(logic.state.webViewKey).toBe(1);
  expect(onBack).not.toHaveBeenCalled();
  await logic.cleanup();
});
