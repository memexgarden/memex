import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { IsOpenPage, PageStandbySettings } from "../../types";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import type { StandbyNoticePlace } from "./in-page-standby-logic";
import type { ActionOptions, StandbyActions } from "./standby-actions";
import type { StandbyToolbarPress } from "./standby-toolbar";
import {
  StandbyToolbarControl,
  type LoadStandbyToolbar,
} from "./standby-toolbar-control";

interface StandbySelectionContext {
  pageWindow: Window & typeof globalThis;
  actions: StandbyActions;
  loadToolbar: LoadStandbyToolbar;
  getSettings(): PageStandbySettings | null;
  isExtensionConnected(): boolean;
  /** The account of now. Null when nobody is signed in. */
  getUserId(): string | null;
  /** The person closed the notice about the update. */
  isNoticeClosed(): boolean;
  /** Loads the rest silently. A failure shows at this place. */
  loadUi(noticePlace: DOMRect): void;
  useMemex(
    noticePlace: StandbyNoticePlace,
    replay: (events: EventEmitter<ExtUIEvent>) => void,
    options?: ActionOptions,
  ): void;
  onToolbarChange(isShown: boolean): void;
  /** The browser could not load the toolbar for the text at this place. */
  onToolbarFailure(noticePlace: DOMRect): void;
}

/** How long the selected text stays the same before the rest loads. */
const QUIET_MS = 250;

/**
 * Shows the toolbar at once for text that the person selects. The in-page UI
 * loads when the selection rests, or at a press on the toolbar, and then its
 * own toolbar takes over.
 * Its promises run without Effect. Reviewed: RX-15
 */
export class StandbySelection {
  /** The toolbar of the in-page UI follows keys and selections itself. */
  uiEvents: EventEmitter<ExtUIEvent> | null = null;
  private readonly toolbar: StandbyToolbarControl;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private wasUsed = false;
  private dismissal: ((events: EventEmitter<ExtUIEvent>) => void) | null = null;
  /** The rest did not start to load yet for the selected text. */
  private isLoadDue = false;
  /** Shift+Escape keeps the toolbar away until the page loads again. */
  private isOffForSession = false;

  constructor(private readonly ctx: StandbySelectionContext) {
    this.toolbar = new StandbyToolbarControl(
      ctx.pageWindow,
      ctx.loadToolbar,
      (press) => this.handlePress(press),
    );
  }

  /** The person starts to select text. */
  readonly prepare = (): void => {
    const settings = this.ctx.getSettings();
    if (this.uiEvents || this.isOffForSession) return;
    if (!settings?.opensOnSelection) return;
    if (!this.ctx.isExtensionConnected()) return;
    // The selection loads it again, and handles the failure.
    this.toolbar.prepare(settings).catch(() => undefined);
  };

  readonly follow = (
    range: Range,
    change: { hasChanged: boolean; isPointerDown: boolean },
  ): void => {
    const { ctx } = this;
    const settings = ctx.getSettings();
    const isConnected = ctx.isExtensionConnected();
    if (
      this.uiEvents ||
      this.isOffForSession ||
      !settings?.opensOnSelection ||
      (!isConnected && ctx.isNoticeClosed())
    ) {
      return;
    }
    // A click or a key on a notice does not use the selected text again.
    const isNew = change.hasChanged || !this.wasUsed;
    if (!isNew && !this.isLoadDue) return;
    this.wasUsed = true;
    if (!isConnected) {
      // Nothing loads after an update, and the notice about it shows here.
      ctx.useMemex(range.getBoundingClientRect(), () => {});
      return;
    }
    if (isNew) this.dropDismissal();
    this.isLoadDue = true;
    clearTimeout(this.quietTimer);
    // The start of the logic, the menus and the sidebar would hold up a person
    // who still selects.
    if (!change.isPointerDown) {
      this.quietTimer = setTimeout(() => {
        this.isLoadDue = false;
        ctx.loadUi(range.getBoundingClientRect());
      }, QUIET_MS);
    }
    if (isNew) void this.show(settings);
  };

  /** Nothing is selected any more. */
  readonly end = (): void => {
    clearTimeout(this.quietTimer);
    this.isLoadDue = false;
    this.toolbar.hide();
    this.ctx.onToolbarChange(false);
  };

  /** "Try again" after the toolbar failed to load. */
  retry(): void {
    const range = getLiveTextSelectionRange(this.ctx.pageWindow);
    this.wasUsed = false;
    if (range) this.follow(range, { hasChanged: true, isPointerDown: false });
  }

  /** The person closed the toolbar with a key, and the text stays selected. */
  readonly dismiss = (key: KeyboardEvent): void => {
    const { altKey, ctrlKey, metaKey, shiftKey } = key;
    const isForSession = shiftKey && !altKey && !ctrlKey && !metaKey;
    if (isForSession && this.toolbar.isShown) this.isOffForSession = true;
    this.end();
    if (this.uiEvents || !getLiveTextSelectionRange(this.ctx.pageWindow)) {
      return;
    }
    // The toolbar of the UI opens by itself for selected text.
    this.dropDismissal();
    this.dismissal = (events) =>
      events.emitDetached({ type: "standbyInputReplayed", key });
    this.ctx.actions.add(this.dismissal, { isForToolbar: true });
  };

  /** The UI and the toolbar of the last run give nothing to this one. */
  restart(): void {
    this.uiEvents = null;
    this.wasUsed = false;
    this.isLoadDue = false;
    this.dismissal = null;
    this.ctx.onToolbarChange(false);
  }

  handOver(events: EventEmitter<ExtUIEvent>, isOpenPage: IsOpenPage): void {
    if (this.uiEvents) return;
    this.uiEvents = events;
    clearTimeout(this.quietTimer);
    if (this.isOffForSession) {
      events.emitDetached({ type: "standbyToolbarTurnedOff" });
    }
    this.ctx.actions.replay(events, isOpenPage, { onlyForToolbar: true });
  }

  /** Returns the position of the button that had the focus of the keyboard. */
  readonly removeToolbar = (): number | null => {
    clearTimeout(this.quietTimer);
    this.ctx.onToolbarChange(false);
    return this.toolbar.remove();
  };

  /**
   * The in-page UI failed to start, and the notice about it takes the place of
   * the toolbar. Returns whether the toolbar of the UI was there.
   */
  takeBack(): boolean {
    this.removeToolbar();
    if (!this.uiEvents) return false;
    this.uiEvents = null;
    return true;
  }

  private dropDismissal(): void {
    if (this.dismissal) this.ctx.actions.drop(this.dismissal);
    this.dismissal = null;
  }

  private async show(settings: PageStandbySettings): Promise<void> {
    try {
      this.ctx.onToolbarChange(await this.toolbar.show(settings));
    } catch {
      // The person can have let go of the text, or the UI has its own toolbar.
      if (!this.toolbar.isShown || this.uiEvents) return;
      this.end();
      // Each selection since the load began waits for it, and only the last counts.
      const range = getLiveTextSelectionRange(this.ctx.pageWindow);
      if (range) this.ctx.onToolbarFailure(range.getBoundingClientRect());
    }
  }

  private handlePress(press: StandbyToolbarPress): void {
    const { ctx } = this;
    const range = getLiveTextSelectionRange(ctx.pageWindow);
    const origin = { range: range?.cloneRange(), userId: ctx.getUserId() };
    const replay = (events: EventEmitter<ExtUIEvent>) =>
      events.emitDetached({
        type: "standbyToolbarPressed",
        press,
        origin,
      });
    if (this.uiEvents) {
      replay(this.uiEvents);
      return;
    }
    this.toolbar.showWaiting(press.button);
    ctx.useMemex(range?.getBoundingClientRect() ?? "corner", replay, {
      keepsSelection: true,
      onlyOnThisPage: true,
      isForToolbar: true,
    });
  }
}
