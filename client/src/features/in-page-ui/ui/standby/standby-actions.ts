import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { IsOpenPage } from "../../types";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";

type ReplayAction = (events: EventEmitter<ExtUIEvent>) => void;

interface PendingAction {
  replay: ReplayAction;
  selection: Range | null;
  pageUrl: string | null;
  isForToolbar: boolean;
}

export interface ActionOptions {
  /** Runs with the text that is selected now. */
  keepsSelection?: boolean;
  /** Runs only while this page is open, as a save must not reach the next one. */
  onlyOnThisPage?: boolean;
  /** Only the toolbar of a selection handles it, which is there first. */
  isForToolbar?: boolean;
}

/**
 * What the person did before the in-page UI could handle it. The toolbar takes
 * its actions first, so the order holds only among the actions of one handover.
 */
export class StandbyActions {
  private pending: PendingAction[] = [];

  constructor(private readonly pageWindow: Window & typeof globalThis) {}

  add(replay: ReplayAction, options: ActionOptions = {}): void {
    const { pageWindow } = this;
    this.pending.push({
      replay,
      selection:
        (options.keepsSelection &&
          getLiveTextSelectionRange(pageWindow)?.cloneRange()) ||
        null,
      pageUrl: options.onlyOnThisPage ? pageWindow.location.href : null,
      isForToolbar: options.isForToolbar === true,
    });
  }

  clear(): void {
    this.pending = [];
  }

  /** The person took it back before it could run. */
  drop(replay: ReplayAction): void {
    this.pending = this.pending.filter((action) => action.replay !== replay);
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  replay(
    events: EventEmitter<ExtUIEvent>,
    isOpenPage: IsOpenPage,
    { onlyForToolbar = false } = {},
  ): void {
    const actions = this.pending.filter(
      ({ isForToolbar }) => isForToolbar || !onlyForToolbar,
    );
    this.pending = this.pending.filter((action) => !actions.includes(action));
    for (const { pageUrl, selection, replay } of actions) {
      if (pageUrl != null && !isOpenPage(pageUrl)) continue;
      if (selection && !getLiveTextSelectionRange(this.pageWindow)) {
        this.pageWindow.getSelection()?.addRange(selection);
      }
      replay(events);
    }
  }
}
