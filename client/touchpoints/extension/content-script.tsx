import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import { isMemexUrl } from "@/features/core/utils/memex-url-utils";
import {
  isBrowserPdfViewer,
  readPagePdfUrl,
} from "@/features/core/utils/page-pdf-url";
import { pageNeedsUi } from "@/features/in-page-ui/utils/page-needs-ui";
import { installBlockedUrlRecovery } from "./content-script-blocked-url-recovery";
import {
  createErrorReporter,
  offerPdf,
  startInPageStandby,
} from "./content-script-standby";
import { isDefaultBlockedContentScriptUrl } from "./content-script-url-policy";

const logger = new ConsoleLoggerService({ minLevel: "debug" });
const reportError = createErrorReporter(logger);

// Stage 0: a small classic script, because manifest content scripts cannot be
// ES modules. It loads the code-split in-page UI module only when a page or a
// person needs it. Until then the standby stands in for the UI, so most pages
// never load it.
const CONTENT_SCRIPT_UI_BUNDLE_FILE = "content-script-ui.js";
const CONTENT_SCRIPT_TOOLBAR_BUNDLE_FILE =
  "content-script-chunks/selection-toolbar.js";
const CONTENT_SCRIPT_PDF_PROMPT_BUNDLE_FILE =
  "content-script-chunks/pdf-open-prompt.js";

interface ContentScriptUiModule {
  startContentScript(standby?: InPageStandbyHandoff): Promise<void>;
}

type ContentScriptGlobal = typeof globalThis & {
  __memex_content_script_running?: boolean;
  __memex_content_script_starting?: boolean;
  __memex_cleanup?: (() => void) | undefined;
  __memex_content_script_startup_error?: string;
};

const global = globalThis as ContentScriptGlobal;

function recordStartupError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  global.__memex_content_script_startup_error = message;
  logger.error("Content-script startup failed", { error });
}

/**
 * Loads an ES module of the extension, also after a failed try.
 * Its promises run without Effect. Reviewed: RX-15
 */
function createImport<Module>(file: string): () => Promise<Module> {
  const url = chrome.runtime.getURL(file);
  let failedImports = 0;
  return async () => {
    try {
      // The browser keeps a failed import, so a retry needs its own address.
      return await import(
        /* @vite-ignore */ failedImports ? `${url}?retry=${failedImports}` : url
      );
    } catch (error) {
      failedImports += 1;
      throw error;
    }
  };
}

const importContentScriptUi = createImport<ContentScriptUiModule>(
  CONTENT_SCRIPT_UI_BUNDLE_FILE,
);
const importToolbar = createImport<typeof import("./content-script-toolbar")>(
  CONTENT_SCRIPT_TOOLBAR_BUNDLE_FILE,
);
const importPdfPrompt = createImport<
  typeof import("./content-script-pdf-prompt")
>(CONTENT_SCRIPT_PDF_PROMPT_BUNDLE_FILE);

async function startContentScriptModule(standby?: InPageStandbyHandoff) {
  if (
    global.__memex_content_script_running ||
    global.__memex_content_script_starting
  ) {
    return;
  }
  global.__memex_content_script_starting = true;
  try {
    const contentScriptModule = await importContentScriptUi();
    await contentScriptModule.startContentScript(standby);
  } finally {
    delete global.__memex_content_script_starting;
  }
}

function startPage() {
  const isMemexPage = isMemexUrl(window.location.href);
  const pdfUrl = isMemexPage ? null : readPagePdfUrl();
  const removePdfOffer = pdfUrl
    ? offerPdf({ pdfUrl, logger, reportError, importPdfPrompt })
    : null;
  const isBrowserPdf = !isMemexPage && isBrowserPdfViewer();

  // The UI of the version before an update is still on the page.
  const hasOutdatedUi = document.getElementById("memex-in-page-ui-host");
  if (hasOutdatedUi || (!isBrowserPdf && pageNeedsUi(window))) {
    void startContentScriptModule().catch(recordStartupError);
    return;
  }

  const setFlags = () => {
    global.__memex_content_script_running = true;
    global.__memex_cleanup = removeStandby;
  };
  const clearFlags = () => {
    delete global.__memex_content_script_running;
    delete global.__memex_cleanup;
  };
  const removeStandby = startInPageStandby({
    isBrowserPdf,
    reportError,
    startUi: (standby) => {
      clearFlags();
      return startContentScriptModule(standby);
    },
    importToolbar,
    onResumed: setFlags,
    onRemoved: () => {
      removePdfOffer?.();
      if (global.__memex_cleanup === removeStandby) clearFlags();
    },
  });
  setFlags();
}

function start() {
  if (
    global.__memex_content_script_running ||
    global.__memex_content_script_starting
  ) {
    return;
  }

  if (typeof global.__memex_cleanup === "function") {
    try {
      global.__memex_cleanup();
    } catch (error) {
      logger.error("Failed to run previous memex cleanup", { error });
    }
  }

  if (!isDefaultBlockedContentScriptUrl(window.location.href)) {
    startPage();
    return;
  }

  // A single-page app can navigate away from a blocked URL; load the module
  // then.
  global.__memex_content_script_running = true;
  const cleanupBlockedUrlRecovery = installBlockedUrlRecovery({
    shouldRunOnUrl: (url) => !isDefaultBlockedContentScriptUrl(url),
    resume: () => {
      cleanupBlockedUrlRecovery();
      delete global.__memex_content_script_running;
      delete global.__memex_cleanup;
      startPage();
    },
  });
  global.__memex_cleanup = () => {
    cleanupBlockedUrlRecovery();
    delete global.__memex_content_script_running;
    delete global.__memex_cleanup;
  };
}

start();
