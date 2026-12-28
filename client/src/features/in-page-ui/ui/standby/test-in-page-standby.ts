import { onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { KeyboardShortcutsService } from "@/features/keyboard-shortcuts/services/keyboard-shortcuts-service";
import {
  rebindSettingsShortcuts,
  unbindSettingsShortcuts,
} from "@/features/settings/utils/settings-shortcut-bindings";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { startWebExtensionRpcCallAttempt } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";
import type { InPageStandbyHandoff } from "../../types";
import { isOpenPage } from "../../utils/page-address";
import { setupStandbyBackground } from "../../utils/test-standby-background";
import {
  InPageStandbyLogic,
  type InPageStandbyDeps,
} from "./in-page-standby-logic";
import { StandbyChannel } from "./standby-channel";
import type { StandbyToolbar } from "./standby-toolbar";

export const PAGE_URL = "https://en.wikipedia.org/wiki/Hypertext";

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
function openPage(): void {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(PAGE_URL);
  for (const name of PAGE_GLOBALS) vi.stubGlobal(name, window[name]);
  // The test page has no layout.
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 30, 10);
}

/**
 * A standby on the real background modules, their Storage and the test
 * database, with fakes for the corner button and for the start of the in-page
 * UI, which is a script that the browser loads.
 */
export async function setupStandby({
  isBrowserPdf,
  prepare,
  shownTrigger,
  loadToolbar,
}: {
  /** The PDF viewer of the browser covers the page. */
  isBrowserPdf?: boolean;
  /** Runs before the standby starts. */
  prepare?: (
    app: Awaited<ReturnType<typeof setupStandbyBackground>>,
  ) => unknown;
  /** Replaces the fake corner button. */
  shownTrigger?: () => InPageStandbyDeps["trigger"];
  /** Runs before the toolbar for selected text loads. Returns another toolbar. */
  loadToolbar?: (
    ...args: Parameters<InPageStandbyDeps["loadToolbar"]>
  ) => Promise<StandbyToolbar | void>;
} = {}) {
  const app = await setupStandbyBackground();
  openPage();
  await prepare?.(app);
  const background = new DirectRpcTransport();
  const stopServer = createRpcServer(background, {
    ...app.modules,
    inPageStandby: app.inPageStandby,
  });
  const bgModules =
    createRpcClient<BackgroundModuleRemoteInterfaces>(background);
  const { runtime } = installFakeChromeRuntime();
  Object.assign(app.webExtAPIs.runtime, runtime);
  vi.stubGlobal("chrome", app.webExtAPIs);

  const starts: {
    handoff: InPageStandbyHandoff;
    finish(): void;
    fail(error: Error): void;
  }[] = [];
  const channel = new StandbyChannel(
    app.webExtAPIs.runtime as unknown as typeof chrome.runtime,
  );
  const keyboardShortcuts = new KeyboardShortcutsService({ document });
  const remove = vi.fn();
  const trigger = {
    isRevealed: () => true,
    isPointerThere: vi.fn(() => true),
    release: vi.fn(() => ({ hasFocus: false, isSpaceDown: false })),
  };
  const toolbar = {
    show: vi.fn(async () => {}),
    hide: vi.fn(),
    showWaiting: vi.fn(),
    getFocusedButton: vi.fn((): number | null => null),
    remove: vi.fn(),
  };
  let pressToolbar: Parameters<InPageStandbyDeps["loadToolbar"]>[1] = () => {
    throw new Error("Nothing loaded the toolbar");
  };
  let isConnected = true;
  const logic = new InPageStandbyLogic({
    pageWindow: window,
    background: {
      readPagePlan: (url, signal) =>
        bgModules({ signal }).inPageStandby.readPagePlan({ url }),
      readPageStatus: (url, signal) =>
        bgModules({ signal }).inPageStandby.readPageStatus({ url }),
      clearBadge: (signal) =>
        bgModules({ signal }).pageInteractions.setBadgeText(""),
      listen: (moduleName, listener) =>
        bgModules[moduleName].events.listen(listener as never),
    },
    channel,
    keyboardShortcuts,
    shortcutBindings: {
      rebind: rebindSettingsShortcuts,
      unbind: unbindSettingsShortcuts,
    },
    trigger: shownTrigger?.() ?? trigger,
    isBrowserPdf,
    isExtensionConnected: () => isConnected,
    loadToolbar: async (look, onPress) => {
      const loaded = await loadToolbar?.(look, onPress);
      pressToolbar = onPress;
      return loaded ?? (toolbar as unknown as StandbyToolbar);
    },
    startUi: (handoff) =>
      new Promise((resolve, reject) => {
        starts.push({ handoff, finish: resolve, fail: reject });
      }),
    remove,
  });
  onTestFinished(async () => {
    logic.cleanup();
    await keyboardShortcuts.cleanup();
    stopServer();
    background.destroy();
  });
  await logic.initialize();

  const uiEvents = new EventEmitter<ExtUIEvent>();
  const received: ExtUIEvent[] = [];
  uiEvents.listen((event) => {
    received.push(event);
  });
  return {
    ...app,
    background,
    logic,
    /** How often the standby read the page from the database. */
    countStatusReads: () =>
      app.paths.filter((path) => path === "get_personal_page_status").length,
    starts,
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
    keyboardShortcuts,
    trigger,
    toolbar,
    /** The person presses a button of the toolbar of the standby. */
    pressToolbar: (press: Parameters<typeof pressToolbar>[0]) =>
      pressToolbar(press),
    remove,
    received,
    disconnectExtension: () => {
      isConnected = false;
    },
    /** The toolbar of a selection is there, and the rest still loads. */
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

export function selectText(text: string): void {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  document.body.append(paragraph);
  window.getSelection()?.selectAllChildren(paragraph);
}

/** Presses the keys in order and releases them, as the browser reports it. */
export function pressKeys(...keys: { code: string; key: string }[]): void {
  const send = (type: string, { code, key }: { code: string; key: string }) => {
    const event = new KeyboardEvent(type, {
      code,
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    // The service accepts only the keys of the user, and a script cannot send one.
    Object.defineProperty(event, "isTrusted", { value: true });
    document.body.dispatchEvent(event);
  };
  for (const key of keys) send("keydown", key);
  for (const key of keys.toReversed()) send("keyup", key);
}

export const ALT = { code: "AltLeft", key: "Alt" };
export const S = { code: "KeyS", key: "s" };
export const H = { code: "KeyH", key: "h" };
