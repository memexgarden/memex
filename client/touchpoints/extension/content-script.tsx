import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import type { FullUiModule } from "@/features/in-page-ui/ui/site-shell/types";
import { isMemexUrl } from "@/features/core/utils/memex-url-utils";
import {
  isBrowserPdfViewer,
  readPagePdfUrl,
} from "@/features/core/utils/page-pdf-url";
import { setupSelfHostedPairingContentBridge } from "@/features/self-hosting/utils/extension/pairing-content-bridge";
import { collectEarlyKeys } from "@/features/in-page-ui/utils/early-keys";
import {
  pageNeedsFullUi,
  pageNeedsSiteShell,
} from "@/features/in-page-ui/utils/page-needs-ui";
import { installBlockedUrlRecovery } from "./content-script-blocked-url-recovery";
import { createErrorReporter } from "./content-script-error-message";
import { startInPageStandby } from "./content-script-standby";
import { isDefaultBlockedContentScriptUrl } from "./content-script-url-policy";

const logger = new ConsoleLoggerService({ minLevel: "debug" });
const reportError = createErrorReporter(logger);

// Stage 0: a small classic script, because manifest content scripts cannot be
// ES modules. It loads the code-split in-page UI module only when a page or a
// person needs it. Until then the standby only waits, without anything on the
// page, so most pages never load it.
const CONTENT_SCRIPT_UI_BUNDLE_FILE = "content-script-ui.js";
const CONTENT_SCRIPT_TOOLBAR_BUNDLE_FILE =
  "content-script-chunks/selection-toolbar.js";
const CONTENT_SCRIPT_PDF_PROMPT_BUNDLE_FILE =
  "content-script-chunks/pdf-open-prompt.js";
const CONTENT_SCRIPT_SITE_SHELL_BUNDLE_FILE =
  "content-script-chunks/site-shell.js";
const CONTENT_SCRIPT_SITE_BUTTONS_BUNDLE_FILE =
  "content-script-chunks/site-buttons.js";

interface ContentScriptUiModule extends FullUiModule {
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
const importSiteShell = createImport<
  typeof import("./content-script-site-shell")
>(CONTENT_SCRIPT_SITE_SHELL_BUNDLE_FILE);
const importSiteButtons = createImport<
  typeof import("./content-script-site-buttons")
>(CONTENT_SCRIPT_SITE_BUTTONS_BUNDLE_FILE);

/** Its promises run without Effect. Reviewed: RX-15 */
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

/** Its promises run without Effect. Reviewed: RX-15 */
async function startSiteShellModule(standby?: InPageStandbyHandoff) {
  if (
    global.__memex_content_script_running ||
    global.__memex_content_script_starting
  ) {
    return;
  }
  global.__memex_content_script_starting = true;
  const takeEarlyKeys = standby?.takeEarlyKeys ?? collectEarlyKeys();
  try {
    let shellModule: Awaited<ReturnType<typeof importSiteShell>>;
    try {
      shellModule = await importSiteShell();
    } finally {
      delete global.__memex_content_script_starting;
    }
    await shellModule.startSiteShell({
      loadFullUi: importContentScriptUi,
      onBlockedAddress: start,
      takeEarlyKeys,
      standby,
    });
  } finally {
    takeEarlyKeys();
  }
}

/**
 * Offers the PDF of the page in the Memex reader. Returns the function that
 * takes the offer away.
 * Its promises run without Effect. Reviewed: RX-15
 */
function showPdfPrompt(pdfUrl: string): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  importPdfPrompt()
    .then(({ mountPdfOpenPrompt }) =>
      mountPdfOpenPrompt({ pdfUrl, logger, reportError, signal }),
    )
    .catch((error: unknown) => reportError(error, "cs-load-pdf-prompt"));
  return () => controller.abort();
}

function startPage() {
  const isMemexPage = isMemexUrl(window.location.href);
  const isHiddenTab = document.visibilityState === "hidden";
  const isBrowserPdf = !isMemexPage && isBrowserPdfViewer();
  let removePdfPrompt: (() => void) | null = null;
  const ensurePdfPrompt = () => {
    if (removePdfPrompt || isMemexPage) return;
    const pdfUrl = readPagePdfUrl();
    if (pdfUrl) removePdfPrompt = showPdfPrompt(pdfUrl);
  };
  if (!isHiddenTab) ensurePdfPrompt();

  // The UI of the version before an update is still on the page, or this is
  // Memex's own origin (which mounts page bridges immediately).
  const hasOutdatedUi = document.getElementById("memex-in-page-ui-host");
  if (hasOutdatedUi || isMemexPage) {
    void startContentScriptModule().catch(recordStartupError);
    return;
  }

  // Tabs opened in the background stay at the tiny standby footprint until
  // focused (or targeted by a background RPC call).
  if (!isHiddenTab && !isBrowserPdf) {
    if (pageNeedsFullUi(window)) {
      void startContentScriptModule().catch(recordStartupError);
      return;
    }
    if (pageNeedsSiteShell(window)) {
      void startSiteShellModule().catch(recordStartupError);
      return;
    }
  }

  const setFlags = () => {
    global.__memex_content_script_running = true;
    global.__memex_cleanup = removeStandby;
  };
  const clearFlags = () => {
    delete global.__memex_content_script_running;
    delete global.__memex_cleanup;
  };
  const removePairingBridge = setupSelfHostedPairingContentBridge();
  const removeStandby = startInPageStandby({
    logger,
    isBrowserPdf,
    startUi: (standby) => {
      removePairingBridge();
      clearFlags();
      return startContentScriptModule(standby);
    },
    startSiteShell: (standby) => {
      removePairingBridge();
      clearFlags();
      return startSiteShellModule(standby);
    },
    onVisible: ensurePdfPrompt,
    importToolbar,
    loadSiteButtons: (loadApp) =>
      importSiteButtons().then(({ loadSiteButtonsStage }) =>
        loadSiteButtonsStage({ loadApp, reportError }),
      ),
    onBlockedAddress: start,
    onResumed: setFlags,
    onRemoved: () => {
      removePairingBridge();
      removePdfPrompt?.();
      removePdfPrompt = null;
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
