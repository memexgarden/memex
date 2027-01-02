import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type {
  ExtUIContextType,
  ExtUIEvent,
} from "@/features/core/live/ui/types";
import { isInsideEditor } from "@/features/core/utils/editor-detection";
import { normalizeModifierKey } from "../../utils/highlight-tooltip-settings";
import {
  getLiveTextSelectionRange,
  isSameRange,
} from "../../utils/live-text-selection";
import { isSelectionEventInsideEditor } from "../../utils/tooltip-event-targets";
import {
  getHighlightingTooltipShortcutConsumer,
  hasShortcutSelection,
  registerHighlightingTooltipShortcutConsumer,
  unregisterHighlightingTooltipShortcutConsumer,
} from "../highlighting-tooltip/shortcut-consumers";
import { createToolbarFontPreload } from "../highlighting-tooltip/toolbar-font-preload";
import { TooltipEvents } from "./tooltip-events";
import {
  classifyTooltipEvent,
  createTooltipRequest,
  restoreSelection,
  type TooltipRequest,
} from "./tooltip-requests";
import type { LazyHighlightingTooltipProps, LoadedTooltip } from "./types";

const MODIFIER_KEYS = [
  ["alt", "Alt", "altKey"],
  ["ctrl", "Control", "ctrlKey"],
  ["meta", "Meta", "metaKey"],
  ["shift", "Shift", "shiftKey"],
] as const;

interface LazyTooltipInputs extends Pick<
  LazyHighlightingTooltipProps,
  "portalRoot" | "onToolbarReady"
> {
  releaseStandbyToolbar?: () => void;
  loadTooltip: () => Promise<LoadedTooltip>;
  /** The page needs the tooltip without a selection or a request. */
  needsTooltip: boolean;
}

interface LazyTooltipDeps {
  bgModules: Pick<ExtUIContextType["bgModules"], "errorHandling">;
  events: EventEmitter<ExtUIEvent>;
  globalLogic: { readonly state: { user?: { id: string } | null } };
  initialInputs: LazyTooltipInputs;
}

interface LazyTooltipState {
  Tooltip: LoadedTooltip | null;
  loadState: TaskState;
  loadError: string | null;
}

/**
 * Stands in for the highlighting tooltip until somebody selects text or asks
 * for it. It listens from the start and keeps what comes before the tooltip.
 */
export class LazyHighlightingTooltipLogic extends Logic<
  LazyTooltipDeps,
  LazyTooltipState
> {
  private requests: TooltipRequest[] = [];
  private isWaiting = false;
  private readonly heldModifiers = new Map<string, KeyboardEvent>();
  private failedSelection: Range | null = null;
  private readonly fontPreload = createToolbarFontPreload();
  private stopListening?: () => void;

  readonly tooltipEvents = new TooltipEvents(this.deps.events, (event) =>
    this.isForTooltip(event),
  );

  constructor(deps: LazyTooltipDeps) {
    super({
      deps,
      initialState: { Tooltip: null, loadState: "pristine", loadError: null },
    });
  }

  // The sidebar asks these before it answers a shortcut about the page. The
  // loaded tooltip registers on its own events, so this stands in for it too.
  hasShortcutSelection = (): boolean =>
    getLiveTextSelectionRange(window) != null ||
    hasShortcutSelection(this.tooltipEvents);
  isShortcutDocumentFocused = (): boolean => document.hasFocus();
  isTopLevelShortcutDocument = (): boolean => true;

  protected async onInitialize(): Promise<void> {
    const { events } = this.deps;
    registerHighlightingTooltipShortcutConsumer(events, this);
    this.registerCleanup(() =>
      unregisterHighlightingTooltipShortcutConsumer(events, this),
    );
    if (this.state.Tooltip) return;
    this.requests = [];
    this.isWaiting = false;
    this.heldModifiers.clear();
    this.listenForRequests();
    this.registerCleanup(() => this.currentInputs.releaseStandbyToolbar?.());
    if (this.currentInputs.needsTooltip) this.loadTooltip();
    this.handleSelection();
    this.currentInputs.onToolbarReady?.();
  }

  protected onInputsChange(): void {
    if (this.currentInputs.needsTooltip) this.loadTooltip();
  }

  private listenForRequests(): void {
    const listening = new AbortController();
    const { signal } = listening;
    const stopEvents = this.listen(this.deps.events, this.handleEvent);
    this.stopListening = this.registerCleanup(() => {
      listening.abort();
      stopEvents();
    });
    for (const type of ["selectionchange", "mouseup", "keyup", "touchend"]) {
      document.addEventListener(type, this.handleSelection, { signal });
    }
    document.addEventListener(
      "selectstart",
      () => void this.fontPreload.start(this.currentInputs.portalRoot),
      { signal },
    );
    for (const type of ["keydown", "keyup"] as const) {
      document.addEventListener(type, this.handleKey, {
        capture: true,
        signal,
      });
    }
  }

  private isForTooltip(event: ExtUIEvent): boolean {
    return (
      event.type !== "shortcutTriggered" ||
      getHighlightingTooltipShortcutConsumer(this.deps.events) === this
    );
  }

  private handleEvent = (event: ExtUIEvent): void => {
    if (event.type === "standbyInputReplayed") {
      this.handleKey(event.key);
      return;
    }
    // A sidebar that loads repeats the shortcuts that waited for it.
    if (this.requests.some((request) => request.event === event)) return;
    if (!this.isForTooltip(event)) return;
    const use = classifyTooltipEvent(event, {
      isLoading: this.isWaiting,
      hasTarget: this.hasShortcutSelection(),
    });
    if (!use) return;
    // The load first adds the keys that are down, which came before the event.
    if (use === "load") this.loadTooltip();
    this.keep(event);
  };

  private keep(event: ExtUIEvent): void {
    this.requests.push(
      createTooltipRequest(event, () => this.deps.globalLogic.state),
    );
  }

  /**
   * A highlight shortcut without a selection depends on the keys that are down,
   * and Escape closes the toolbar that is about to open.
   */
  private handleKey = (key: KeyboardEvent): void => {
    if (key.repeat) return;
    const isDown = key.type === "keydown";
    // The autofill of the browser sends key events without a key.
    const name = normalizeModifierKey(key.key ?? "");
    const isModifier = MODIFIER_KEYS.some(([id]) => id === name);
    if (isDown) {
      for (const [id, keyName, flag] of MODIFIER_KEYS) {
        if (name !== id && !key[flag]) continue;
        if (this.heldModifiers.has(id)) continue;
        // Standby can replay only the shortcut key itself (with its modifier
        // flags set) because the modifier went down before the UI loaded.
        const modifierKey =
          name === id
            ? key
            : new KeyboardEvent("keydown", { key: keyName, [flag]: true });
        this.heldModifiers.set(id, modifierKey);
        if (this.isWaiting) {
          this.keep({ type: "standbyInputReplayed", key: modifierKey });
        }
      }
      if (this.isWaiting && name === "escape") {
        this.currentInputs.releaseStandbyToolbar?.();
        this.keep({ type: "standbyInputReplayed", key });
      }
      return;
    }
    if (isModifier) {
      this.heldModifiers.delete(name);
      if (this.isWaiting) this.keep({ type: "standbyInputReplayed", key });
    }
  };

  private handleSelection = (event?: Event): void => {
    const range = getLiveTextSelectionRange(window);
    if (!range) {
      if (this.isWaiting) this.currentInputs.releaseStandbyToolbar?.();
      return;
    }
    const isChange = event?.type === "selectionchange";
    const isInEditor =
      !event || isChange
        ? isInsideEditor(event, document)
        : isSelectionEventInsideEditor({
            event,
            ownerDocument: document,
            ownerWindow: window,
          });
    if (isInEditor) {
      this.currentInputs.releaseStandbyToolbar?.();
      return;
    }
    if (isChange) this.dropDismissal();
    // One message for each selection, not one for each step of its drag.
    if (
      this.state.loadState === "error" &&
      (isChange || isSameRange(range, this.failedSelection))
    ) {
      return;
    }
    this.loadTooltip();
  };

  /** New text opens the toolbar again. Shift+Escape holds for the session. */
  private dropDismissal(): void {
    this.requests = this.requests.filter(
      ({ event }) =>
        event.type !== "standbyInputReplayed" ||
        event.key.key !== "Escape" ||
        event.key.shiftKey,
    );
  }

  private loadTooltip(): void {
    if (this.isWaiting || this.state.Tooltip) return;
    this.isWaiting = true;
    for (const key of this.heldModifiers.values()) {
      this.keep({ type: "standbyInputReplayed", key });
    }
    void this.executeTask("load", () =>
      Effect.tryPromise({
        try: () => this.currentInputs.loadTooltip(),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => this.handleLoadFailure(error)),
        ),
        Effect.map((Tooltip) => this.setState({ Tooltip })),
      ),
    );
  }

  /** The person tries again, so an old request must not run then too. */
  private handleLoadFailure(error: unknown): void {
    this.requests = [];
    this.isWaiting = false;
    this.currentInputs.releaseStandbyToolbar?.();
    this.failedSelection =
      getLiveTextSelectionRange(window)?.cloneRange() ?? null;
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "lazy-highlighting-tooltip:load", errorClass: "red" },
    });
    this.deps.events.emitDetached({
      type: "showError",
      errorCategory: "red",
      message: "Failed to load the Memex highlight toolbar. Try again.",
    });
  }

  /** The tooltip calls it each time it starts to listen. */
  handleLoadedToolbarReady = (): void => {
    this.stopListening?.();
    const requests = this.requests;
    this.requests = [];
    this.isWaiting = false;
    this.currentInputs.onToolbarReady?.();
    for (const { event, isCurrent, selection } of requests) {
      if (!isCurrent()) continue;
      if (selection && !restoreSelection(selection)) continue;
      this.tooltipEvents.deliver(event);
    }
  };
}
