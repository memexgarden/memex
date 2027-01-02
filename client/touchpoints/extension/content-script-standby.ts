import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { isInsideEditor } from "@/features/core/utils/editor-detection";
import type {
  EarlyKey,
  InPageStandbyHandoff,
  IsOpenPage,
  PageStandbyStatus,
  PageWakeCheckResult,
  PageWakeSettings,
  StandbyTriggerHandoff,
} from "@/features/in-page-ui/types";
import { followStandbyAccount } from "@/features/in-page-ui/ui/standby/standby-account";
import { holdStandbyCalls } from "@/features/in-page-ui/ui/standby/standby-calls";
import { followStandbyCorner } from "@/features/in-page-ui/ui/standby/standby-corner";
import { createStandbyNotices } from "@/features/in-page-ui/ui/standby/standby-notices";
import {
  createStandbyQueue,
  type UiEvents,
} from "@/features/in-page-ui/ui/standby/standby-queue";
import {
  followStandbySiteButtons,
  type LoadSiteButtonsStage,
} from "@/features/in-page-ui/ui/standby/standby-site-buttons";
import { followStandbySelection } from "@/features/in-page-ui/ui/standby/standby-text-selection";
import {
  pageNeedsFullUi,
  pageNeedsSiteShell,
  pageRunsSiteShell,
} from "@/features/in-page-ui/utils/page-needs-ui";
import { createEarlyKey } from "@/features/in-page-ui/utils/early-keys";
import { findPressedShortcut } from "@/features/in-page-ui/utils/preparsed-shortcuts";
import {
  FAILED_WAKE_CHECK,
  WAKE_CHECK_MESSAGE,
  type WakeCheckMessage,
} from "@/features/in-page-ui/utils/wake-check-message";
import type { RpcEvent, RpcRequest } from "@/features/web-extension-rpc/types";
import { createErrorReporter } from "./content-script-error-message";
import { isDefaultBlockedContentScriptUrl } from "./content-script-url-policy";

type EventModule = "settings" | "pageInteractions";
type BackgroundEvent<Module extends EventModule> = Parameters<
  Parameters<BackgroundModuleRemoteInterfaces[Module]["events"]["listen"]>[0]
>[0];

/**
 * Why the in-page UI loads. "page": nobody waits for it. "hint": the person
 * comes near Memex. "use": the person used Memex.
 */
type LoadReason = "page" | "hint" | "use";

/** A new version of the extension runs in this tab. */
const REPLACED_EVENT = "memex-in-page-standby-replaced";

const TOOLBAR_SHORTCUTS = ["createHighlight", "createAnnotation"];
const SELECTION_SHORTCUTS = [...TOOLBAR_SHORTCUTS, "askAi", "search"];
const MODIFIERS = [
  ["altKey", "Alt"],
  ["ctrlKey", "Control"],
  ["metaKey", "Meta"],
  ["shiftKey", "Shift"],
] as const;

const isConnected = () => Boolean(chrome.runtime?.id);
const hasModifier = (e: KeyboardEvent) => MODIFIERS.some(([k]) => e[k]);
const isModifierKey = ({ key }: KeyboardEvent) =>
  MODIFIERS.some(([, name]) => name === key);

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return Promise.race([
    work,
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    ),
  ]);
}

/**
 * Zero-DOM wake-up loader until the page or user needs the in-page UI.
 * Promises run without Effect. Reviewed: RX-15
 */
export function startInPageStandby({
  logger,
  isBrowserPdf = false,
  startUi,
  startSiteShell,
  onVisible,
  importToolbar,
  loadSiteButtons,
  onBlockedAddress,
  onResumed,
  onRemoved,
}: {
  logger: LoggerServiceInterface;
  isBrowserPdf?: boolean;
  startUi(handoff: InPageStandbyHandoff): Promise<void>;
  /** Without it every page gets the full in-page UI. */
  startSiteShell?(handoff: InPageStandbyHandoff): Promise<void>;
  onVisible?(): void;
  importToolbar(): Promise<typeof import("./content-script-toolbar")>;
  loadSiteButtons: LoadSiteButtonsStage;
  /** The standby left, because Memex does not run on the address of now. */
  onBlockedAddress(): void;
  onResumed(): void;
  onRemoved(): void;
}): () => void {
  const { runtime } = chrome;
  const queue = createStandbyQueue();
  const everything = new AbortController();
  /** The keys stay until the person releases the ones that are down. */
  const keys = new AbortController();
  const { signal } = everything;

  let phase: "idle" | "loading" | "ready" | "removed" = "idle";
  let loadCount = 0;
  let checkCount = 0;
  let checkedUrl = "";
  /** The answer for the UI, which can load before it comes. */
  let lastCheck: Promise<PageWakeCheckResult> | null = null;
  let settings: PageWakeSettings | null = null;
  let page: PageStandbyStatus | null = null;
  let isChecking = false;
  /** Keys from before the first answer. Null after it. */
  let earlyKeys: EarlyKey[] | null = [];
  let isModifierDown = false;
  let readyEvents: UiEvents | null = null;
  let isPersonWaiting = false;
  /** The button of the UI asks where the pointer is until it shows. */
  let isCornerInUse = false;

  const reportError = createErrorReporter(logger);
  const notices = createStandbyNotices({
    getSettings: () => settings,
    onClose: () => {
      queue.clear();
      siteButtons.dropWaiting();
    },
  });

  // ---- The page, as the background knows it
  const checkPage = ({ again = false } = {}): void => {
    const url = window.location.href;
    if (phase !== "idle" || (url === checkedUrl && !again)) return;
    // Hidden tabs stay asleep at minimal RAM until focused or explicitly called.
    if (document.visibilityState === "hidden") return;
    // Nobody answers after an update, and the person hears of it at a use.
    if (!isConnected()) return;
    if (isDefaultBlockedContentScriptUrl(url)) {
      remove();
      onBlockedAddress();
      return;
    }
    if (url !== checkedUrl) page = null;
    checkedUrl = url;
    const count = ++checkCount;
    const hadAccount = account.getUserId() !== undefined;
    if (
      !isBrowserPdf &&
      (pageNeedsFullUi(window) || pageNeedsSiteShell(window))
    ) {
      lastCheck = null;
      loadUi("page");
      return;
    }
    if (!isBrowserPdf) siteButtons.follow();
    const message: WakeCheckMessage = { type: WAKE_CHECK_MESSAGE, url };
    const check: Promise<PageWakeCheckResult> = runtime
      .sendMessage(message)
      .then(
        (result: PageWakeCheckResult | undefined) =>
          result ?? FAILED_WAKE_CHECK,
        // The in-page UI reads the page itself, and shows and reports what fails.
        () => FAILED_WAKE_CHECK,
      );
    lastCheck = check;
    isChecking = true;
    void check.then((result) => {
      if (count !== checkCount || signal.aborted) return;
      isChecking = false;
      // Another account can sign in while the first answer is on its way.
      const hasOtherAccount =
        !hadAccount &&
        account.getUserId() !== undefined &&
        result.page !== null &&
        result.page.userId !== account.getUserId();
      if (hasOtherAccount && phase === "idle") checkPage({ again: true });
      else applyCheck(result);
    });
  };

  const applyCheck = (result: PageWakeCheckResult): void => {
    const { plan } = result;
    const hadSettings = settings !== null;
    settings = plan.kind === "signed-out" ? null : (plan.settings ?? null);
    if (result.page) account.setUserId(result.page.userId);
    // Without a page there is no corner button, and no save to follow.
    page = isBrowserPdf ? null : result.page;
    if (!settings?.opensOnSelection) selection.end();
    // No event follows for text that was selected before the settings.
    else if (!hadSettings) selection.start();
    const early = earlyKeys ?? [];
    earlyKeys = null;
    let ranShortcut = false;
    for (const { event, url } of early) {
      if (url !== window.location.href) continue;
      if (event.type === "keyup") {
        if (!ranShortcut) continue;
        if (readyEvents) {
          readyEvents.emitDetached({
            type: "standbyInputReplayed",
            key: event,
          });
        } else if (!selection.uiEvents) replayKey(event);
      } else if (runShortcut(event)) {
        ranShortcut = true;
      }
    }
    // Without the settings, only the UI can answer the shortcuts of a PDF.
    const needsUi =
      plan.kind === "load-ui" && (!isBrowserPdf || !plan.settings);
    if (needsUi) loadUi("page");
    else checkTrigger();
  };

  // A tab that nobody sees asks again when it shows.
  const checkIfVisible = (): void => {
    if (document.visibilityState === "visible") checkPage({ again: true });
  };
  const account = followStandbyAccount({
    runtime,
    onChangeStart: () => siteButtons.dropWaiting(),
    onAnnounced: (isOther) => {
      if (!isChecking || isOther) checkIfVisible();
    },
  });
  /** Any other result than undefined tells Chrome that an answer follows. */
  const handleMessage = (message: RpcEvent): undefined => {
    if (message?.type !== "RPC_EVENT") return;
    const [event] = message.args;
    if (message.moduleName === "settings") {
      const change = event as BackgroundEvent<"settings">;
      if (change.type === "uninstall") remove();
      else checkIfVisible();
    } else if (message.moduleName === "pageInteractions") {
      const change = event as BackgroundEvent<"pageInteractions">;
      if (
        (change.type === "entityCreated" || change.type === "entityUpdated") &&
        page &&
        change.entity.external_id === page.externalId
      ) {
        // Saved from somewhere else, so the status that was read is old.
        lastCheck = null;
        loadUi("page");
      }
    }
  };

  // ---- The calls of the background
  const answerCall = ({ moduleName, methodName, args }: RpcRequest) => {
    switch (`${moduleName}.${methodName}`) {
      case "lifecycle.checkLoaded":
        return { result: { status: "loaded" } };
      case "lifecycle.unload": {
        const [options] = args as [{ canReinject?: boolean } | undefined];
        if (options?.canReinject) remove();
        return {
          result: { status: "unloaded" },
          // The in-page UI tells the person about the update when they use it.
          isAlsoForUi: !options?.canReinject,
        };
      }
      case "navigation.handleUrlChanged":
        checkPage();
        return {};
      case "auth.setCurrentUserEntitlements":
        return {};
      default:
        return null;
    }
  };
  const calls = holdStandbyCalls({
    runtime,
    answer: answerCall,
    onUiCall: (deliver, isAnswered) => {
      queue.add(deliver, { keepsSelection: !isAnswered });
      if (!isAnswered) loadUi("use");
    },
  });

  // ---- The corner of the button
  const getTrigger = () => (page && settings?.trigger) || null;
  const corner = followStandbyCorner({
    getPosition: () => getTrigger()?.position ?? null,
    onEnter: () => {
      // The pointer can be on its way to a button of the notice, which is there.
      if (!notices.isShown()) loadUi("hint");
    },
  });
  const checkTrigger = (): void => {
    if (!getTrigger()) return;
    // Without a pointer that can hover, the button always shows.
    if (!window.matchMedia("(hover: hover)").matches) loadUi("page");
    else corner.check();
  };

  // ---- The keys
  const replayKey = (key: KeyboardEvent): void =>
    queue.add(
      (events) => events.emitDetached({ type: "standbyInputReplayed", key }),
      { isForToolbar: true },
    );
  /** Returns whether these keys are a shortcut. */
  const runShortcut = (event: KeyboardEvent): boolean => {
    const shortcut = findPressedShortcut(settings?.shortcuts ?? [], event);
    if (!shortcut) return false;
    const triggered: ExtUIEvent = {
      type: "shortcutTriggered",
      shortcutId: shortcut.id,
      ...(event.shiftKey ? { shiftKey: true } : {}),
    };
    const isForToolbar = TOOLBAR_SHORTCUTS.includes(shortcut.id);
    const uiEvents = readyEvents ?? (isForToolbar ? selection.uiEvents : null);
    if (uiEvents) {
      // The UI tells a second press with the modifier still down from a new one.
      uiEvents.emitDetached({ type: "standbyInputReplayed", key: event });
      uiEvents.emitDetached(triggered);
      return true;
    }
    if (!selection.uiEvents) replayKey(event);
    queue.add((events) => events.emitDetached(triggered), {
      keepsSelection: SELECTION_SHORTCUTS.includes(shortcut.id),
      onlyOnThisPage: true,
      isForToolbar,
    });
    loadUi("use");
    return true;
  };
  const handleKey = (event: KeyboardEvent): void => {
    isModifierDown = hasModifier(event);
    if (phase === "ready" && !isModifierDown) {
      keys.abort();
      return;
    }
    if (
      event.type === "keydown" &&
      event.isTrusted &&
      !event.repeat &&
      isModifierDown &&
      !isInsideEditor(event, document)
    ) {
      // The UI can listen already, before it takes over.
      const isUiThere = phase !== "idle";
      if (earlyKeys) {
        earlyKeys.push(createEarlyKey(event));
      } else if (runShortcut(event)) {
        event.preventDefault();
        if (isUiThere) event.stopImmediatePropagation();
        return;
      }
    }
    if (earlyKeys && event.type === "keyup" && isModifierKey(event)) {
      earlyKeys.push(createEarlyKey(event));
    }
    if (phase === "loading") {
      if (!selection.uiEvents && (isModifierDown || isModifierKey(event))) {
        replayKey(event);
      }
    } else if (
      phase === "idle" &&
      event.type === "keydown" &&
      event.key === "Tab" &&
      !notices.isShown() &&
      getTrigger()
    ) {
      // The next stop of the keyboard can be the corner button.
      loadUi("hint");
    }
  };

  // ---- The in-page UI
  const loadUi = (reason: LoadReason): void => {
    if (reason !== "page") isPersonWaiting = true;
    if (phase !== "idle") return;
    if (!isConnected()) {
      if (
        reason === "use" ||
        (reason === "hint" && !notices.isOutdatedClosed())
      ) {
        notices.showOutdated();
      }
      return;
    }
    phase = "loading";
    notices.dismiss();
    siteButtons.tellWaiting("running");
    const count = ++loadCount;
    const isCurrent = () => phase === "loading" && count === loadCount;
    const usesSiteShell =
      !isBrowserPdf && !pageNeedsFullUi(window) && pageRunsSiteShell(window);
    const startRuntime = (usesSiteShell && startSiteShell) || startUi;
    startRuntime(createHandoff(isCurrent)).then(
      () => {
        // Somebody stopped the UI while it started.
        if (isCurrent()) remove();
      },
      (error: unknown) => {
        if (isCurrent()) {
          phase = "idle";
          isCornerInUse = false;
          lastCheck = null;
          selection.takeBack();
          onResumed();
          siteButtons.tellWaiting("failed");
          siteButtons.takeBack();
          if (isPersonWaiting) notices.showLoadError(() => loadUi("use"));
          isPersonWaiting = false;
        }
        reportError(error, "cs-load-ui");
      },
    );
  };

  const siteButtons = followStandbySiteButtons({
    loadStage: loadSiteButtons,
    loadApp: (reason) => {
      // The notice offers the next try, and a press on the button is one too.
      if (reason === "hint" && notices.isShown()) return;
      if (reason !== "site-use") loadUi(reason);
      else if (isConnected() || !notices.isOutdatedClosed()) loadUi("use");
      if (!isConnected()) siteButtons.dropWaiting();
    },
    onLoadFailure: (error) => {
      reportError(error, "cs-load-site-buttons");
      // The site shell adds the buttons too.
      loadUi("page");
    },
    getSettings: () => settings,
    onRemoved: () => {
      // An app that fails to start takes them away too, and they come back.
      if (phase !== "loading") account.stop();
    },
  });

  const createTriggerHandoff = (
    isCurrent: () => boolean,
  ): StandbyTriggerHandoff => {
    isCornerInUse = true;
    return {
      // The pointer can leave the corner while the UI loads.
      isRevealed: () =>
        (isCurrent() || phase === "ready") && corner.isPointerThere(),
      release: () => {
        isCornerInUse = false;
        if (phase === "ready") corner.stop();
        return { hasFocus: false, isSpaceDown: false };
      },
    };
  };
  const createHandoff = (isCurrent: () => boolean): InPageStandbyHandoff => ({
    runtimeEvents: calls.runtimeEvents,
    takeEarlyKeys: () => earlyKeys?.splice(0) ?? [],
    takePageStatus: async (wanted) => {
      const check = lastCheck;
      lastCheck = null;
      if (!check) return undefined;
      const { page: read } = await untilAborted(check, wanted.signal);
      return read?.userId === wanted.userId &&
        read.externalId === wanted.externalId
        ? read.status
        : undefined;
    },
    trigger: corner.isPointerThere()
      ? createTriggerHandoff(isCurrent)
      : undefined,
    siteButtons: siteButtons.standing,
    passOnSelection: () =>
      settings && isCurrent()
        ? { settings, selection: selection.passOn() }
        : null,
    handleToolbarReady: (events, isOpenPage) => {
      if (isCurrent()) selection.handOver(events, isOpenPage);
    },
    handleToolbarShown: selection.createToolbarRelease(),
    handleUiReady: (events, isOpenPage) => {
      if (isCurrent()) handOver(events, isOpenPage);
    },
  });

  const stopFollowing = (): void => {
    everything.abort();
    runtime.onMessage.removeListener(handleMessage);
    notices.dismiss();
  };
  const handOver = (events: UiEvents, isOpenPage: IsOpenPage): void => {
    phase = "ready";
    readyEvents = events;
    stopFollowing();
    // The Logic of the site can connect later, and an account change drops the
    // presses that wait for it.
    if (!siteButtons.canWait()) account.stop();
    if (!isCornerInUse) corner.stop();
    if (!isModifierDown) keys.abort();
    calls.release();
    selection.finish(events, isOpenPage);
  };
  const remove = (): void => {
    if (phase === "removed") return;
    phase = "removed";
    stopFollowing();
    corner.stop();
    siteButtons.standing.remove();
    keys.abort();
    calls.stop();
    selection.remove();
    queue.clear();
    onRemoved();
  };

  // A tab can still hold the script of the version before an update.
  document.dispatchEvent(new Event(REPLACED_EVENT));
  document.addEventListener(
    REPLACED_EVENT,
    () => {
      if (!isConnected()) remove();
    },
    { signal },
  );

  // Before the selection, which handles the same keys on the window.
  for (const type of ["keydown", "keyup"] as const) {
    window.addEventListener(type, handleKey, {
      capture: true,
      signal: keys.signal,
    });
  }
  const selection = followStandbySelection({
    signal,
    queue,
    getSettings: () => settings,
    getUserId: () => account.getUserId() ?? null,
    isConnected,
    createToolbar: async (look, onPress) => {
      try {
        const { createStandbyToolbar } = await importToolbar();
        return createStandbyToolbar(look, onPress);
      } catch (error) {
        reportError(error, "cs-load-toolbar");
        throw error;
      }
    },
    loadUi,
    onToolbarFailure: notices.showLoadError,
  });
  window.addEventListener("popstate", () => checkPage(), { signal });
  window.addEventListener("hashchange", () => checkPage(), { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") {
        onVisible?.();
        checkPage({ again: true });
      }
    },
    { signal },
  );
  runtime.onMessage.addListener(handleMessage);
  checkPage();
  return remove;
}
