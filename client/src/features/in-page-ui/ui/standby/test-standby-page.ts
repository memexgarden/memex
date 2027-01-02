import { expect, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { startWebExtensionRpcCallAttempt } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";
import { loadSiteButtonsStage } from "../../../../../touchpoints/extension/content-script-site-buttons";
import { startInPageStandby } from "../../../../../touchpoints/extension/content-script-standby";
import type { InPageStandbyHandoff } from "../../types";
import { isOpenPage } from "../../utils/page-address";
import { setupStandbyBackground } from "../../utils/test-standby-background";
import { WAKE_CHECK_MESSAGE } from "../../utils/wake-check-message";
import type {
  StandbyToolbar,
  StandbyToolbarLook,
  StandbyToolbarPress,
} from "./standby-toolbar";

export const PAGE_URL = "https://en.wikipedia.org/wiki/Hypertext";
const NOTICE_HOST = "memex-in-page-standby-host";

const PAGE_GLOBALS = [
  "DOMRect",
  "Event",
  "HTMLElement",
  "KeyboardEvent",
  "MouseEvent",
  "MutationObserver",
  "Node",
  "Range",
] as const;

/** The page of the test account's browser becomes this website. */
function openPage(url: string, canHover: boolean): void {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
  for (const name of PAGE_GLOBALS) vi.stubGlobal(name, window[name]);
  vi.spyOn(window, "matchMedia").mockImplementation(
    () => Object.assign(new EventTarget(), { matches: canHover }) as never,
  );
  // The test page has no layout.
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 30, 10);
}

/**
 * The start script on the real background modules, their Storage and the test
 * database. The browser loads the in-page UI, so its start is a fake.
 */
export async function setupStandbyPage({
  url = PAGE_URL,
  html = "",
  canHover = true,
  isBrowserPdf,
  prepare,
  loadToolbar,
  buildToolbar,
}: {
  url?: string;
  /** What the site shows. */
  html?: string;
  canHover?: boolean;
  /** The PDF viewer of the browser covers the page. */
  isBrowserPdf?: boolean;
  /** Runs before the start script. */
  prepare?: (
    app: Awaited<ReturnType<typeof setupStandbyBackground>>,
  ) => unknown;
  /** Runs while the browser loads the toolbar for selected text. */
  loadToolbar?: () => Promise<void>;
  /** Replaces the fake toolbar. */
  buildToolbar?: (
    look: StandbyToolbarLook,
    onPress: (press: StandbyToolbarPress) => void,
  ) => StandbyToolbar;
} = {}) {
  const app = await setupStandbyBackground();
  openPage(url, canHover);
  document.body.innerHTML = html;
  await prepare?.(app);
  const { runtime, connections } = installFakeChromeRuntime({
    callingTabId: 1,
  });
  const reports: unknown[] = [];
  let checks = 0;
  let answers = 0;
  Object.assign(app.webExtAPIs.runtime, runtime, {
    id: "memex",
    sendMessage: async (message: { type: string; url: string }) => {
      if (message.type !== WAKE_CHECK_MESSAGE) {
        reports.push(message);
        return undefined;
      }
      checks += 1;
      try {
        // Chrome sends JSON.
        return JSON.parse(
          JSON.stringify(await app.standby.readPageWakeCheck(message)),
        );
      } finally {
        answers += 1;
      }
    },
  });
  vi.stubGlobal("chrome", app.webExtAPIs);
  for (const name of ["auth", "settings", "pageInteractions"] as const) {
    const { events } = app.modules[name];
    let isForwarding = false;
    onTestFinished(
      events.listen((event: unknown) => {
        // In single-process tests that also attach a WebExtensionRpcTransport
        // server to `runtime.onMessage`, avoid bouncing the same event back.
        if (isForwarding) return;
        isForwarding = true;
        try {
          const message = {
            type: "RPC_EVENT",
            moduleName: name,
            event: "event",
            args: [event],
          };
          runtime.onMessage.emit(message, undefined, undefined);
        } finally {
          isForwarding = false;
        }
      }),
    );
  }

  const elements = document.querySelectorAll("*").length;
  const starts: {
    app: "full-ui" | "site-shell";
    handoff: InPageStandbyHandoff;
    finish(): void;
    fail(error: Error): void;
  }[] = [];
  const toolbar = {
    show: vi.fn(async () => {}),
    hide: vi.fn(),
    showWaiting: vi.fn(),
    getFocusedButton: vi.fn((): number | null => null),
    remove: vi.fn(),
  };
  let pressToolbar: (press: StandbyToolbarPress) => void = () => {
    throw new Error("Nothing loaded the toolbar");
  };
  const start =
    (startedApp: "full-ui" | "site-shell") => (handoff: InPageStandbyHandoff) =>
      new Promise<void>((finish, fail) => {
        starts.push({ app: startedApp, handoff, finish, fail });
      });
  const onRemoved = vi.fn();
  const onBlockedAddress = vi.fn();
  const onResumed = vi.fn();
  const createStandbyToolbar = vi.fn(
    (
      look: StandbyToolbarLook,
      onPress: (press: StandbyToolbarPress) => void,
    ) => {
      pressToolbar = onPress;
      return (
        buildToolbar?.(look, onPress) ?? (toolbar as unknown as StandbyToolbar)
      );
    },
  );
  const remove = startInPageStandby({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    isBrowserPdf,
    startUi: start("full-ui"),
    startSiteShell: start("site-shell"),
    loadSiteButtons: (loadApp) =>
      loadSiteButtonsStage({
        loadApp,
        reportError: (error, context, errorClass) =>
          void reports.push({ error, context, errorClass }),
      }),
    onBlockedAddress,
    importToolbar: async () => {
      await loadToolbar?.();
      return { createStandbyToolbar };
    },
    onResumed,
    onRemoved,
  });
  onTestFinished(remove);

  const uiEvents = new EventEmitter<ExtUIEvent>();
  const received: ExtUIEvent[] = [];
  uiEvents.listen((event) => void received.push(event));
  return {
    ...app,
    runtime,
    connections,
    remove,
    onBlockedAddress,
    onRemoved,
    onResumed,
    reports,
    starts,
    toolbar,
    createToolbar: createStandbyToolbar,
    received,
    countChecks: () => checks,
    /** The script knows the answer to its last check. */
    waitForAnswer: async () => {
      await vi.waitFor(() =>
        expect(checks > 0 && answers === checks).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve));
    },
    /** The elements that the start script put on the page. */
    countAddedElements: () => document.querySelectorAll("*").length - elements,
    pressToolbar: (press: StandbyToolbarPress) => pressToolbar(press),
    /** Calls a method that the page serves, as the background does. */
    callPage: (moduleName: string, methodName: string, args: unknown[]) =>
      startWebExtensionRpcCallAttempt({
        request: {
          type: "RPC_REQUEST",
          id: crypto.randomUUID(),
          moduleName,
          methodName,
          args,
        },
        attempt: 0,
        tabId: undefined,
        signal: undefined,
        timeoutMs: 0,
        trace: () => {},
        onStreamEnd: () => {},
        onStreamError: () => {},
      }).promise,
    /** An update replaced this version of the extension. */
    disconnectExtension: () => {
      Object.assign(app.webExtAPIs.runtime, { id: undefined });
    },
    /** The toolbar of the UI is there, and the rest still loads. */
    showToolbar: () =>
      starts.at(-1)?.handoff.handleToolbarReady(uiEvents, isOpenPage),
    /** The start of the UI ended with a UI that handles its events. */
    showUi: (start = starts.at(-1)) => {
      if (!start) throw new Error("Nothing started the in-page UI");
      start.handoff.handleUiReady(uiEvents, isOpenPage);
      start.finish();
    },
  };
}

/** The background answered, and nothing loaded the in-page UI. */
export async function setupIdlePage(
  options?: Parameters<typeof setupStandbyPage>[0],
) {
  const app = await setupStandbyPage(options);
  await app.waitForAnswer();
  if (app.starts.length > 0) throw new Error("The in-page UI loads already");
  return app;
}

/** The UI loads while the status read of the page has no answer. */
export async function setupHeldStatusRead() {
  const held =
    Promise.withResolvers<
      ReturnType<Awaited<ReturnType<typeof setupStandbyBackground>>["holdNext"]>
    >();
  const app = await setupStandbyPage({
    prepare: async (background) => {
      await background.savePage(PAGE_URL);
      held.resolve(background.holdNext("get_personal_page_status"));
    },
  });
  const { reached, release } = await held.promise;
  await reached;
  // The person presses the icon of the extension before the answer.
  void app.callPage("ui", "toggleSidebar", []);
  await vi.waitFor(() => expect(app.starts).toHaveLength(1));
  return { ...app, release };
}

/** Longer than a selection has to rest. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

export function selectText(text = "Hypertext is text"): void {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  document.body.append(paragraph);
  window.getSelection()?.selectAllChildren(paragraph);
  document.dispatchEvent(new Event("selectionchange"));
}

export function movePointer(clientX: number, clientY: number): void {
  window.dispatchEvent(new MouseEvent("mousemove", { clientX, clientY }));
}

export const moveToCorner = () =>
  movePointer(window.innerWidth - 20, window.innerHeight - 20);

export function sendKey(
  type: "keydown" | "keyup",
  init: KeyboardEventInit,
  target: EventTarget = document.body,
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init,
  });
  // A script cannot send a trusted key.
  Object.defineProperty(event, "isTrusted", { value: true });
  target.dispatchEvent(event);
  return event;
}

/** Presses Alt and this letter, and releases them. Returns the press. */
export function pressAlt(
  letter: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const alt = { code: "AltLeft", key: "Alt" };
  const key = { code: `Key${letter}`, key: letter.toLowerCase() };
  sendKey("keydown", { ...alt, altKey: true });
  const event = sendKey("keydown", { ...key, altKey: true, ...init });
  sendKey("keyup", { ...key, altKey: true });
  sendKey("keyup", alt);
  return event;
}

export const getNotice = () =>
  document.getElementById(NOTICE_HOST)?.shadowRoot ?? null;

export const pressNotice = (label: string) =>
  [...(getNotice()?.querySelectorAll("button") ?? [])]
    .find(({ textContent }) => textContent === label)!
    .click();
