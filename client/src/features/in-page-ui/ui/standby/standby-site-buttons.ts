import { getSiteButtonsIds } from "@/features/core/live/site-buttons/site-buttons-pages";
import type {
  SiteButtonsLoadReason,
  SiteButtonsStage,
  StandingSiteButtons,
} from "@/features/core/live/site-buttons/types";
import type { PageWakeSettings } from "../../types";
import { createStandbyNotices } from "./standby-notices";

export type LoadSiteButtonsStage = (
  loadApp: (reason: SiteButtonsLoadReason) => void,
) => Promise<SiteButtonsStage>;

/**
 * Shows the buttons of the open site while no app is loaded. Only pages that
 * have such buttons load their code.
 * Its promises run without Effect. Reviewed: RX-15
 */
export function followStandbySiteButtons({
  loadStage,
  loadApp,
  onLoadFailure,
  getSettings,
  onRemoved,
}: {
  loadStage: LoadSiteButtonsStage;
  loadApp(reason: SiteButtonsLoadReason): void;
  onLoadFailure(error: unknown): void;
  getSettings(): PageWakeSettings | null;
  /** The app took the buttons away. No press waits any more. */
  onRemoved(): void;
}) {
  let stage: SiteButtonsStage | null = null;
  let isLoading = false;
  /** The app adds the buttons itself, or nobody wants them. */
  let isOver = false;
  let hasLogicFailed = false;
  let isFailureClosed = false;
  // Not the notice of the standby, which goes when the app takes over.
  const notices = createStandbyNotices({
    getSettings,
    onClose: () => {
      isFailureClosed = true;
    },
  });

  const requestApp = (reason: SiteButtonsLoadReason): void => {
    if (!hasLogicFailed) {
      loadApp(reason);
      return;
    }
    if (reason !== "use" && (reason !== "site-use" || isFailureClosed)) return;
    // The browser keeps the failed import, so a new try here fails too.
    if (chrome.runtime?.id) notices.showReloadError();
    else notices.showOutdated();
  };
  const follow = (): void => {
    if (isOver) return;
    const ids = getSiteButtonsIds(window.location);
    if (stage) {
      stage.show(ids);
      return;
    }
    if (ids.length === 0 || isLoading) return;
    isLoading = true;
    loadStage(requestApp).then(
      (loaded) => {
        isLoading = false;
        if (isOver) return;
        stage = loaded;
        // The person can be on another page of the site by now.
        follow();
      },
      (error: unknown) => {
        isLoading = false;
        onLoadFailure(error);
      },
    );
  };
  const standing: StandingSiteButtons = {
    connect(buttons, host) {
      if (!stage) isOver = true;
      return stage?.connect(buttons, host) ?? null;
    },
    handleLogicFailure() {
      hasLogicFailed = true;
      stage?.handleLogicFailure();
    },
    remove() {
      isOver = true;
      stage?.remove();
      notices.dismiss();
      onRemoved();
    },
  };
  return {
    follow,
    standing,
    /** Whether a press can wait for the Logic. */
    canWait: () => !isOver && (stage !== null || isLoading),
    tellWaiting: (state: "running" | "failed") => stage?.tellWaiting(state),
    dropWaiting: () => stage?.dropWaiting(),
    /** The app failed to start, and can have taken the buttons away. */
    takeBack(): void {
      isOver = false;
      // Without their code the app had to add them, so a new load would fail
      // into the next start of the app, again and again.
      if (stage) follow();
    },
  };
}
