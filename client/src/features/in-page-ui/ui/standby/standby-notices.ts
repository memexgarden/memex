import type { PageWakeSettings } from "../../types";
import { showStandbyNotice } from "./standby-notice";

/** The one notice on the page while the in-page UI is not there. */
export function createStandbyNotices({
  getSettings,
  onClose,
}: {
  getSettings(): PageWakeSettings | null;
  /** The person does not wait for Memex any more. */
  onClose(): void;
}) {
  let dismissShown: (() => void) | null = null;
  let isOutdatedShown = false;
  let isOutdatedClosed = false;

  const show = (
    message: string,
    label: string,
    run: () => void,
    handleClose = () => {},
  ): (() => void) => {
    dismissShown?.();
    const clear = () => {
      if (dismissShown === dismiss) dismissShown = null;
    };
    const remove = showStandbyNotice({
      message,
      action: { label, run: () => (clear(), run()) },
      onClose: () => (clear(), onClose(), handleClose()),
      settings: getSettings(),
    });
    const dismiss = () => {
      if (dismissShown !== dismiss) return;
      dismissShown = null;
      remove();
    };
    return (dismissShown = dismiss);
  };

  return {
    isShown: () => dismissShown !== null,
    dismiss: () => dismissShown?.(),
    showLoadError: (retry: () => void): (() => void) =>
      show("Memex could not load.", "Try again", retry),
    /** For code that this tab cannot load again. */
    showReloadError: (): (() => void) =>
      show("Memex could not load.", "Reload", () => window.location.reload()),
    /** The person closed the notice about the update before. */
    isOutdatedClosed: () => isOutdatedClosed,
    showOutdated(): void {
      if (isOutdatedShown) return;
      isOutdatedShown = true;
      show(
        "Memex was updated. Reload this tab to use it.",
        "Reload",
        () => window.location.reload(),
        () => {
          isOutdatedShown = false;
          isOutdatedClosed = true;
        },
      );
    },
  };
}
