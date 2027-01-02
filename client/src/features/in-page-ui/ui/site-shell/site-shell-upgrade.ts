import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { waitForAbort } from "@/features/core/utils/cache-read";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import type { InPageStandbyHandoff, PageWakeSettings } from "../../types";
import { isOpenPage } from "../../utils/page-address";
import { holdStandbyCalls } from "../standby/standby-calls";
import { createStandbyNotices } from "../standby/standby-notices";
import { createStandbyQueue } from "../standby/standby-queue";
import { followStandbySelection } from "../standby/standby-text-selection";
import type { StandbyToolbar } from "../standby/standby-toolbar";
import {
  isSelectionConsumingEvent,
  isSelectionToolbarEvent,
} from "./site-shell-events";
import type { SiteShellLogic } from "./site-shell-logic";

type UiEvents = EventEmitter<ExtUIEvent>;

const isModifierKey = ({ key }: KeyboardEvent) =>
  ["Alt", "Control", "Meta", "Shift"].includes(key);

/**
 * Why the full in-page UI loads. "page": nobody waits for it. "hint": the
 * person comes near Memex. "use": the person used Memex.
 */
type UpgradeReason = "page" | "hint" | "use";

/** What the full in-page UI tells while it attaches. */
export interface SiteShellUpgradeSteps {
  /** From now on a failure needs a new small app. */
  handleStart(): void;
  /** The person came to the corner button, so its actions show at once. */
  isRibbonWaiting(): boolean;
  /** The toolbar of a selection handles its events from now on. */
  handleToolbarReady(events: UiEvents): void;
  /** Returns the position of the button that had the focus of the keyboard. */
  handleToolbarShown(): number | null;
  /** The full UI handles its events from now on, first those that waited. */
  handleUiReady(events: UiEvents, logic: ContentScriptGlobalUILogic): void;
}

export interface SiteShellUpgradeDeps {
  /** The events of Chrome, or of the standby that started the shell. */
  runtime: Parameters<typeof holdStandbyCalls>[0]["runtime"];
  isConnected(): boolean;
  getShell(): Pick<
    SiteShellLogic,
    "events" | "setSaveNotificationInteraction" | "showPageAsSaved" | "state"
  >;
  createToolbar: Parameters<typeof followStandbySelection>[0]["createToolbar"];
  /** Loads the full in-page UI and attaches it. */
  attachFullUi(steps: SiteShellUpgradeSteps): Effect.Effect<void, unknown>;
  /** The full UI failed after it took over. */
  restartShell(): void;
  /** The background asks this version to leave the page. */
  dispose(): void;
  reportError(error: unknown, context: string): void;
}

/**
 * Attaches the full in-page UI to the shell, once. What the person did before
 * that UI could handle it waits here and then runs there, once.
 */
export function createSiteShellUpgrade(deps: SiteShellUpgradeDeps) {
  const queue = createStandbyQueue();
  const lifetime = new AbortController();
  /** Shorter: the full UI has its own listeners when it is ready. */
  const listening = new AbortController();
  /** "attaching": the full UI took over, and does not listen yet. */
  let phase: "idle" | "loading" | "attaching" | "ready" | "disposed" = "idle";
  let loadCount = 0;
  let isPersonWaiting = false;
  let isRibbonWaiting = false;
  let fullLogic: ContentScriptGlobalUILogic | null = null;
  let logicActions: ((logic: ContentScriptGlobalUILogic) => void)[] = [];
  let saveEvents: ExtUIEvent[] = [];
  let settings: PageWakeSettings | null = null;
  let lastKey: KeyboardEvent | null = null;

  const notices = createStandbyNotices({
    getSettings: () => settings,
    onClose: () => queue.clear(),
  });

  const request = (reason: UpgradeReason): void => {
    if (reason !== "page") isPersonWaiting = true;
    if (phase !== "idle") return;
    if (!deps.isConnected()) {
      if (reason !== "page") notices.showOutdated();
      return;
    }
    phase = "loading";
    notices.dismiss();
    // The message of a save must not close while its next step loads.
    deps.getShell().setSaveNotificationInteraction("focus", true);
    const count = ++loadCount;
    const isCurrent = () =>
      count === loadCount && (phase === "loading" || phase === "attaching");
    void runBoundaryEffect(upgradeEffect(isCurrent));
  };

  const upgradeEffect = (isCurrent: () => boolean): Effect.Effect<void> =>
    Effect.suspend(() => deps.attachFullUi(createSteps(isCurrent))).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          deps.reportError(error, "cs-load-ui");
          if (isCurrent()) fail();
        }),
      ),
      // The stop of the shell ends the wait.
      Effect.raceFirst(waitForAbort(lifetime.signal)),
    );

  const fail = (): void => {
    const hasTakenOver = phase === "attaching";
    phase = "idle";
    selection.takeBack();
    logicActions = [];
    saveEvents = [];
    if (hasTakenOver) {
      deps.restartShell();
    } else {
      const shell = deps.getShell();
      shell.setSaveNotificationInteraction("focus", false);
      shell.showPageAsSaved(false);
    }
    if (isPersonWaiting) notices.showLoadError(() => request("use"));
    isPersonWaiting = false;
    isRibbonWaiting = false;
  };

  const createSteps = (isCurrent: () => boolean): SiteShellUpgradeSteps => ({
    handleStart: () => {
      if (isCurrent()) phase = "attaching";
    },
    isRibbonWaiting: () => isCurrent() && isRibbonWaiting,
    handleToolbarReady: (events) => {
      if (isCurrent()) selection.handOver(events, isOpenPage);
    },
    handleToolbarShown: selection.createToolbarRelease(),
    handleUiReady: (events, logic) => {
      if (isCurrent()) handOver(events, logic);
    },
  });

  const handOver = (
    events: UiEvents,
    logic: ContentScriptGlobalUILogic,
  ): void => {
    phase = "ready";
    fullLogic = logic;
    listening.abort();
    notices.dismiss();
    calls.release();
    // The full UI saves the page now, and shows how that goes.
    deps.getShell().showPageAsSaved(false);
    for (const event of saveEvents) events.emitDetached(event);
    for (const run of logicActions) run(logic);
    saveEvents = [];
    logicActions = [];
    selection.finish(events, isOpenPage);
  };

  const stop = (): void => {
    if (phase === "disposed") return;
    phase = "disposed";
    listening.abort();
    lifetime.abort();
    notices.dismiss();
    calls.stop();
    selection.remove();
    queue.clear();
  };

  const add = (event: ExtUIEvent): void => {
    const isForToolbar = isSelectionToolbarEvent(event);
    if (event.type === "shortcutTriggered" && lastKey) {
      // The full UI tells a second press with the modifier still down.
      const key = lastKey;
      queue.add(
        (events) => events.emitDetached({ type: "standbyInputReplayed", key }),
        { isForToolbar },
      );
    }
    queue.add((events) => events.emitDetached(event), {
      keepsSelection: isSelectionConsumingEvent(event),
      onlyOnThisPage: event.type !== "showError",
      isForToolbar,
    });
  };

  /** The toolbar of the full UI is there before the rest of that UI. */
  const giveToToolbar = (event: ExtUIEvent): boolean => {
    if (!selection.uiEvents || !isSelectionToolbarEvent(event)) return false;
    selection.uiEvents.emitDetached(event);
    return true;
  };

  const handleFullRuntimeEvent = (event: ExtUIEvent): void => {
    if (phase === "ready" || phase === "disposed") return;
    if (giveToToolbar(event)) return;
    if (event.type === "sidebarOpen" && event.mode === "ribbon") {
      isRibbonWaiting = true;
    }
    add(event);
    request(event.type === "showError" ? "page" : "use");
  };

  const calls = holdStandbyCalls({
    runtime: deps.runtime,
    answer: ({ moduleName, methodName, args }) => {
      switch (`${moduleName}.${methodName}`) {
        case "lifecycle.checkLoaded":
          return { result: { status: "loaded" } };
        case "lifecycle.unload": {
          const [options] = args as [{ canReinject?: boolean } | undefined];
          if (options?.canReinject) deps.dispose();
          return {
            result: { status: "unloaded" },
            // The full UI tells the person about the update.
            isAlsoForUi: !options?.canReinject,
          };
        }
        case "navigation.handleUrlChanged": {
          const [{ url }] = args as [{ url: string }];
          // The full Logic follows it too when it took over.
          deps.getShell().events.emitDetached({ type: "page_urlChanged", url });
          return {};
        }
        case "auth.setCurrentUserEntitlements":
          return {};
        default:
          return null;
      }
    },
    onUiCall: (deliver, isAnswered) => {
      queue.add(deliver, { keepsSelection: !isAnswered });
      if (!isAnswered) request("use");
    },
  });

  // Before the selection, which handles the same keys on the window.
  window.addEventListener(
    "keydown",
    (event) => {
      lastKey = event;
    },
    { capture: true, passive: true, signal: listening.signal },
  );
  window.addEventListener(
    "keyup",
    (event) => {
      if (
        (phase === "loading" || phase === "attaching") &&
        !selection.uiEvents &&
        isModifierKey(event)
      ) {
        queue.add(
          (events) =>
            events.emitDetached({ type: "standbyInputReplayed", key: event }),
          { isForToolbar: true },
        );
      }
    },
    { capture: true, passive: true, signal: listening.signal },
  );
  const selection = followStandbySelection({
    signal: listening.signal,
    queue,
    getSettings: () => settings,
    getUserId: () => deps.getShell().state.user?.id ?? null,
    isConnected: deps.isConnected,
    createToolbar: (look, onPress): Promise<StandbyToolbar> =>
      runBoundaryEffect(
        Effect.tryPromise({
          try: () => deps.createToolbar(look, onPress),
          catch: (error) => error,
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => deps.reportError(error, "cs-load-toolbar")),
          ),
        ),
      ),
    loadUi: request,
    onToolbarFailure: notices.showLoadError,
  });

  return {
    request,
    stop,
    /** The transport of the shell gives these calls to the full UI. */
    runtimeEvents: calls.runtimeEvents,
    isReady: () => phase === "ready",
    handleFullRuntimeEvent,
    /** How a save goes, for the full UI that does not listen yet. */
    handleSaveEvent(event: ExtUIEvent): void {
      if (phase === "attaching") saveEvents.push(event);
    },
    /** The full UI gets it when it loads, and does not load for it. */
    handleCarriedEvent(event: ExtUIEvent): void {
      if (phase === "ready" || phase === "disposed") return;
      if (giveToToolbar(event)) return;
      if (
        event.type === "standbyInputReplayed" &&
        event.key.type === "keydown"
      ) {
        // A shortcut that follows belongs to this key.
        lastKey = null;
      }
      add(event);
    },
    /** For what the full UI does without an event. */
    runInFullLogic(action: (logic: ContentScriptGlobalUILogic) => void): void {
      if (fullLogic) {
        action(fullLogic);
        return;
      }
      logicActions.push(action);
      request("use");
    },
    /** The standby followed the selection of the person until now. */
    adoptSelection({
      settings: known,
      selection: passed,
    }: NonNullable<
      ReturnType<NonNullable<InPageStandbyHandoff["passOnSelection"]>>
    >): void {
      settings = known;
      selection.adopt(passed);
    },
    setPageSettings(next: PageWakeSettings | null): void {
      const hadSettings = settings !== null;
      settings = next;
      if (!next?.opensOnSelection) selection.end();
      // No event follows for text that was selected before the settings.
      else if (!hadSettings) selection.start();
    },
  };
}
