import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { IsOpenPage } from "../../types";
import {
  getLiveTextSelectionRange,
  isSameRange,
} from "../../utils/live-text-selection";

export type UiEvents = EventEmitter<ExtUIEvent>;
export type ReplayAction = (events: UiEvents) => void;

interface WaitingAction {
  replay: ReplayAction;
  selection: Range | null;
  pageUrl: string | null;
  isForToolbar: boolean;
}

/**
 * What the person did before the in-page UI could handle it. The toolbar takes
 * its actions first, so the order holds only among the actions of one handover.
 */
export function createStandbyQueue() {
  let waiting: WaitingAction[] = [];
  return {
    add(
      replay: ReplayAction,
      options: {
        /** Runs with the text that is selected now. */
        keepsSelection?: boolean;
        /** A save must not reach the next page of the tab. */
        onlyOnThisPage?: boolean;
        /** Only the toolbar of a selection handles it, which is there first. */
        isForToolbar?: boolean;
      } = {},
    ): void {
      waiting.push({
        replay,
        selection:
          (options.keepsSelection &&
            getLiveTextSelectionRange(window)?.cloneRange()) ||
          null,
        pageUrl: options.onlyOnThisPage ? window.location.href : null,
        isForToolbar: options.isForToolbar === true,
      });
    },
    /** The person took it back before it could run. */
    drop(replay: ReplayAction): void {
      waiting = waiting.filter((action) => action.replay !== replay);
    },
    clear(): void {
      waiting = [];
    },
    replay(
      events: UiEvents,
      isOpenPage: IsOpenPage,
      { onlyForToolbar = false } = {},
    ): void {
      const actions = waiting.filter(
        ({ isForToolbar }) => isForToolbar || !onlyForToolbar,
      );
      waiting = waiting.filter((action) => !actions.includes(action));
      for (const { pageUrl, selection, isForToolbar, replay } of actions) {
        if (pageUrl != null && !isOpenPage(pageUrl)) continue;
        if (
          selection &&
          !isSameRange(getLiveTextSelectionRange(window), selection)
        ) {
          if (selection.collapsed || !selection.startContainer.isConnected) {
            if (isForToolbar) continue;
          } else {
            const current = window.getSelection();
            current?.removeAllRanges();
            current?.addRange(selection);
          }
        }
        replay(events);
      }
    },
  };
}

export type StandbyQueue = ReturnType<typeof createStandbyQueue>;
