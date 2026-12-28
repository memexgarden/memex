import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import {
  InPageStandbyLogic,
  type StandbyBackground,
} from "@/features/in-page-ui/ui/standby/in-page-standby-logic";
import { StandbyChannel } from "@/features/in-page-ui/ui/standby/standby-channel";
import { StandbyView } from "@/features/in-page-ui/ui/standby/standby-view";
import { KeyboardShortcutsService } from "@/features/keyboard-shortcuts/services/keyboard-shortcuts-service";
import {
  rebindSettingsShortcuts,
  unbindSettingsShortcuts,
} from "@/features/settings/utils/settings-shortcut-bindings";

/** A new version of the extension runs in this tab. */
const STANDBY_REPLACED_EVENT = "memex-in-page-standby-replaced";

const isExtensionConnected = () => Boolean(chrome.runtime?.id);

type ReportError = (error: unknown, context: string) => void;

/** The start script has no RPC client that could report its errors. */
export function createErrorReporter(
  logger: LoggerServiceInterface,
): ReportError {
  const channel = new StandbyChannel(chrome.runtime);
  return (error, context) => {
    logger.error("The content script failed", { error, context });
    const event: ErrorHandlingBackgroundEvent = {
      type: "captureError",
      // An `Error` loses its fields in a message.
      error:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : error,
      options: { context, errorClass: "red" },
    };
    void channel.emit("errorHandling", event);
  };
}

/**
 * Offers the PDF of the page in the Memex reader. Returns the function that
 * takes the offer away.
 * Its promises run without Effect. Reviewed: RX-15
 */
export function offerPdf({
  pdfUrl,
  logger,
  reportError,
  importPdfPrompt,
}: {
  pdfUrl: string;
  logger: LoggerServiceInterface;
  reportError: ReportError;
  importPdfPrompt(): Promise<typeof import("./content-script-pdf-prompt")>;
}): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  importPdfPrompt()
    .then(({ mountPdfOpenPrompt }) =>
      mountPdfOpenPrompt({ pdfUrl, logger, reportError, signal }),
    )
    .catch((error: unknown) => reportError(error, "cs-load-pdf-prompt"));
  return () => controller.abort();
}

/**
 * Lets the page wait for the in-page UI until it needs it. Returns the
 * function that takes the standby off the page.
 * Its promises run without Effect. Reviewed: RX-15
 */
export function startInPageStandby({
  isBrowserPdf,
  reportError,
  startUi,
  importToolbar,
  onResumed,
  onRemoved,
}: {
  isBrowserPdf: boolean;
  reportError: ReportError;
  startUi(handoff: InPageStandbyHandoff): Promise<void>;
  importToolbar(): Promise<typeof import("./content-script-toolbar")>;
  /** The UI failed to start, and the standby waits for the next use. */
  onResumed(): void;
  onRemoved(): void;
}): () => void {
  const channel = new StandbyChannel(chrome.runtime);
  const background: StandbyBackground = {
    readPagePlan: (url, signal) =>
      channel.call("inPageStandby", "readPagePlan", [{ url }], signal),
    readPageStatus: (url, signal) =>
      channel.call("inPageStandby", "readPageStatus", [{ url }], signal),
    clearBadge: (signal) =>
      channel.call("pageInteractions", "setBadgeText", [""], signal),
    listen: (moduleName, listener) => channel.listen(moduleName, listener),
  };

  // A tab can still hold the standby of the version before an update.
  document.dispatchEvent(new Event(STANDBY_REPLACED_EVENT));
  const removeIfOutdated = () => {
    if (!isExtensionConnected()) remove();
  };
  document.addEventListener(STANDBY_REPLACED_EVENT, removeIfOutdated);

  const view = new StandbyView(
    window,
    chrome.runtime.getURL("/public/files/icons/memexLogo.svg"),
  );
  const stop = () => {
    document.removeEventListener(STANDBY_REPLACED_EVENT, removeIfOutdated);
    logic.cleanup();
  };
  const remove = () => {
    stop();
    view.remove();
    onRemoved();
  };
  const logic = new InPageStandbyLogic({
    pageWindow: window,
    background,
    channel,
    keyboardShortcuts: new KeyboardShortcutsService({ document }),
    shortcutBindings: {
      rebind: rebindSettingsShortcuts,
      unbind: unbindSettingsShortcuts,
    },
    trigger: view,
    isBrowserPdf,
    isExtensionConnected,
    loadToolbar: async (look, onPress) => {
      try {
        const { createStandbyToolbar } = await importToolbar();
        return createStandbyToolbar(look, onPress);
      } catch (error) {
        reportError(error, "cs-load-toolbar");
        throw error;
      }
    },
    startUi: async (handoff) => {
      try {
        await startUi(handoff);
      } catch (error) {
        if (!logic.state.isUiReady) onResumed();
        reportError(error, "cs-load-ui");
        throw error;
      }
    },
    remove,
  });
  view.connect(logic);
  // After the view, which has to see that the UI is ready.
  logic.subscribe(() => {
    if (logic.state.isUiReady) stop();
  });
  void logic.initialize().catch((error) => reportError(error, "cs-standby"));
  return remove;
}
