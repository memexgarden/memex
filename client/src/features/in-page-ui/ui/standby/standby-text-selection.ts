import { isInsideEditor } from "@/features/core/utils/editor-detection";
import type { IsOpenPage, PageWakeSettings } from "../../types";
import { isPressOnText } from "../../utils/is-press-on-text";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import type { ReplayAction, StandbyQueue, UiEvents } from "./standby-queue";
import type {
  StandbyToolbar,
  StandbyToolbarLook,
  StandbyToolbarPress,
} from "./standby-toolbar";

/** What the next follower of the page needs to go on without a change. */
export interface StandbySelectionState {
  /** Null while none is built. */
  toolbar: StandbyToolbar | null;
  /** The toolbar shows, or it will as soon as it loaded. */
  isWanted: boolean;
  isOffForSession: boolean;
  /** The key that closed the toolbar for the text that is still selected. */
  dismissal: KeyboardEvent | null;
  /** The presses on that toolbar go to the next follower from now on. */
  forwardPresses(press: (pressed: StandbyToolbarPress) => void): void;
}

/** How long the selected text stays the same before the in-page UI loads. */
const QUIET_MS = 250;

/**
 * Shows the toolbar at once for text that the person selects. The in-page UI
 * loads when the selection rests, or at a press on the toolbar, and then its
 * own toolbar takes over.
 * Its promises run without Effect. Reviewed: RX-15
 */
export function followStandbySelection({
  signal,
  queue,
  getSettings,
  getUserId,
  isConnected,
  createToolbar,
  loadUi,
  onToolbarFailure,
}: {
  signal: AbortSignal;
  queue: StandbyQueue;
  getSettings(): PageWakeSettings | null;
  /** The account of now. Null when nobody is signed in. */
  getUserId(): string | null;
  isConnected(): boolean;
  createToolbar(
    look: StandbyToolbarLook,
    onPress: (press: StandbyToolbarPress) => void,
  ): Promise<StandbyToolbar>;
  loadUi(reason: "hint" | "use"): void;
  /** The browser could not load the toolbar for the text that is selected. */
  onToolbarFailure(retry: () => void): () => void;
}) {
  let toolbar: StandbyToolbar | null = null;
  let releaseToolbar: (() => number | null) | null = null;
  let loading: Promise<StandbyToolbar> | null = null;
  /** It shows, or it will as soon as it loaded. */
  let isWanted = false;
  /** The toolbar of the in-page UI follows keys and selections itself. */
  let uiEvents: UiEvents | null = null;
  let pointer: PointerEvent | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  /** The in-page UI did not start to load yet for the selected text. */
  let isLoadDue = false;
  /** Shift+Escape keeps the toolbar away until the page loads again. */
  let isOffForSession = false;
  let dismissal: { key: KeyboardEvent; replay: ReplayAction } | null = null;
  /** The next follower has the toolbar that this one built. */
  let pressNext: ((pressed: StandbyToolbarPress) => void) | null = null;
  let removeToolbarError: (() => void) | null = null;

  const isActive = () =>
    !uiEvents && !isOffForSession && getSettings()?.opensOnSelection === true;

  /** Builds it hidden. Null when somebody removed it in the meantime. */
  const prepare = async (
    look: StandbyToolbarLook,
  ): Promise<StandbyToolbar | null> => {
    if (toolbar) return toolbar;
    const current = (loading ??= createToolbar(look, press));
    try {
      const loaded = await current;
      if (loading === current) {
        toolbar = loaded;
        loading = null;
      }
      return toolbar === loaded ? loaded : null;
    } catch (error) {
      if (loading === current) loading = null;
      throw error;
    }
  };

  const show = async (look: StandbyToolbarLook): Promise<void> => {
    isWanted = true;
    try {
      const shown = await prepare(look);
      const range = getLiveTextSelectionRange(window);
      if (shown && isWanted && range) await shown.show(range, look);
    } catch {
      // The person can have let go of the text, or the UI has its own toolbar.
      if (!isWanted || uiEvents) return;
      end();
      if (getLiveTextSelectionRange(window)) {
        removeToolbarError = onToolbarFailure(() => follow(true));
      }
    }
  };

  /** Nothing is selected any more. */
  const end = (): void => {
    clearTimeout(quietTimer);
    isLoadDue = false;
    isWanted = false;
    removeToolbarError?.();
    removeToolbarError = null;
    toolbar?.hide();
  };

  const follow = (hasChanged: boolean): void => {
    // A key or a click on the page does not use the selected text again.
    if (!hasChanged && !isLoadDue) return;
    const range = getLiveTextSelectionRange(window);
    if (!range) {
      end();
      return;
    }
    const settings = getSettings();
    if (!settings || !isActive() || isInsideEditor(null, document)) return;
    if (!isConnected()) {
      loadUi("hint");
      return;
    }
    isLoadDue = true;
    clearTimeout(quietTimer);
    // The start of the UI would hold up a person who still selects.
    if (!pointer) {
      quietTimer = setTimeout(() => {
        isLoadDue = false;
        loadUi("hint");
      }, QUIET_MS);
    }
    if (hasChanged) {
      dropDismissal();
      void show(settings);
    }
  };

  const press = (pressed: StandbyToolbarPress): void => {
    if (pressNext) {
      pressNext(pressed);
      return;
    }
    const range = getLiveTextSelectionRange(window);
    const origin = { range: range?.cloneRange(), userId: getUserId() };
    const replay: ReplayAction = (events) =>
      events.emitDetached({
        type: "standbyToolbarPressed",
        press: pressed,
        origin,
      });
    if (uiEvents) {
      replay(uiEvents);
      return;
    }
    toolbar?.showWaiting(pressed.button);
    queue.add(replay, {
      keepsSelection: true,
      onlyOnThisPage: true,
      isForToolbar: true,
    });
    loadUi("use");
  };

  const dropDismissal = (): void => {
    if (dismissal) queue.drop(dismissal.replay);
    dismissal = null;
  };
  /** The toolbar of the UI opens by itself for selected text. */
  const keepDismissal = (key: KeyboardEvent): void => {
    dropDismissal();
    const replay: ReplayAction = (events) =>
      events.emitDetached({ type: "standbyInputReplayed", key });
    dismissal = { key, replay };
    queue.add(replay, { isForToolbar: true });
  };

  /** The person closed the toolbar with a key, and the text stays selected. */
  const dismiss = (key: KeyboardEvent): void => {
    const { altKey, ctrlKey, metaKey, shiftKey } = key;
    if (isWanted && shiftKey && !altKey && !ctrlKey && !metaKey) {
      isOffForSession = true;
    }
    end();
    if (uiEvents || !getLiveTextSelectionRange(window)) return;
    keepDismissal(key);
  };

  const remove = (): number | null => {
    releaseToolbar = null;
    end();
    void loading?.then(
      (late) => late.remove(),
      () => undefined,
    );
    loading = null;
    const focused = toolbar?.getFocusedButton() ?? null;
    toolbar?.remove();
    toolbar = null;
    return focused;
  };

  const handOver = (events: UiEvents, isOpenPage: IsOpenPage): void => {
    if (uiEvents) return;
    uiEvents = events;
    clearTimeout(quietTimer);
    if (isOffForSession) {
      events.emitDetached({ type: "standbyToolbarTurnedOff" });
    }
    queue.replay(events, isOpenPage, { onlyForToolbar: true });
  };

  const capture = { capture: true, passive: true, signal };
  window.addEventListener(
    "pointerdown",
    (event) => {
      pointer = event;
    },
    capture,
  );
  // The page can stop the mouseup, and the selection may not change any more.
  for (const type of ["pointerup", "pointercancel"]) {
    window.addEventListener(
      type,
      () => {
        pointer = null;
        follow(false);
      },
      capture,
    );
  }
  document.addEventListener(
    "selectstart",
    (event) => {
      const settings = getSettings();
      if (!settings || !isActive() || !isConnected()) return;
      if (isInsideEditor(event, document)) return;
      if (pointer && !isPressOnText(document, pointer)) return;
      // The selection loads it again, and handles the failure.
      prepare(settings).catch(() => undefined);
    },
    { signal },
  );
  document.addEventListener("selectionchange", () => follow(true), { signal });
  for (const type of ["keydown", "keyup"] as const) {
    window.addEventListener(
      type,
      (event) => {
        if (type === "keydown" && event.key === "Escape") dismiss(event);
        else follow(false);
      },
      capture,
    );
  }

  return {
    get uiEvents() {
      return uiEvents;
    },
    end,
    /** Follows text that was selected before the settings were there. */
    start: () => follow(true),
    handOver,
    /** Placement can follow UI readiness. A failed start must lose its callback. */
    createToolbarRelease() {
      const release = (): number | null =>
        releaseToolbar === release ? remove() : null;
      releaseToolbar = release;
      return release;
    },
    finish(events: UiEvents, isOpenPage: IsOpenPage): void {
      // The lazy toolbar can already listen while its replacement still loads.
      const wasListening = uiEvents !== null;
      handOver(events, isOpenPage);
      queue.replay(events, isOpenPage);
      if (
        !wasListening ||
        !releaseToolbar ||
        !toolbar ||
        !isWanted ||
        !getLiveTextSelectionRange(window)
      ) {
        remove();
      }
    },
    /** Gives the toolbar to the follower of the app that comes now. */
    passOn(): StandbySelectionState {
      const passed: StandbySelectionState = {
        toolbar,
        isWanted,
        isOffForSession,
        dismissal: dismissal?.key ?? null,
        forwardPresses: (next) => {
          pressNext = next;
        },
      };
      dropDismissal();
      clearTimeout(quietTimer);
      isWanted = false;
      toolbar = null;
      return passed;
    },
    /** Goes on where the follower before it stopped. */
    adopt(passed: StandbySelectionState): void {
      toolbar = passed.toolbar;
      isWanted = passed.isWanted;
      isOffForSession = passed.isOffForSession;
      passed.forwardPresses(press);
      if (passed.dismissal) keepDismissal(passed.dismissal);
      if (!isWanted) return;
      // The toolbar shows already, and the rest of the UI still has to load.
      isLoadDue = true;
      follow(toolbar === null);
    },
    /** Returns the position of the button that had the focus of the keyboard. */
    remove,
    /** The in-page UI failed to start. */
    takeBack(): void {
      remove();
      uiEvents = null;
    },
  };
}
