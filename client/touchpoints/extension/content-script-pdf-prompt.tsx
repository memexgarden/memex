import { Effect } from "effect";
import { createRoot } from "react-dom/client";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { createPublicFrontendApp } from "@/features/core/live/create-public-frontend-app";
import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
import {
  createMount,
  PDF_PAGE_HOST_CSS,
} from "@/features/in-page-ui/ui/shadow-dom-mount";
import { shadowRootIsolationVariants } from "@/features/in-page-ui/ui/shadow-root-isolation";
import { BackgroundPdfReaderService } from "@/features/pdf-open-prompt/services/background-pdf-reader-service";
import { PdfOpenPrompt } from "@/features/pdf-open-prompt/ui";
import { SettingsLocalStorage } from "@/features/settings/storage/settings-local-storage";
import {
  applyUIThemeToDocument,
  resolveUIThemePreference,
  subscribeToSystemUIThemeChange,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import { loadStoredThemePreference } from "./content-script-stored-theme";

/**
 * Loaded by content-script.js on a page that shows a PDF. Puts the button that
 * opens the PDF in the Memex reader on the page, until the signal aborts.
 */
export function mountPdfOpenPrompt({
  pdfUrl,
  logger,
  reportError,
  signal,
}: {
  pdfUrl: string;
  logger: LoggerServiceInterface;
  reportError(error: unknown, context: string): void;
  signal: AbortSignal;
}): Promise<void> {
  const settings = new SettingsLocalStorage({
    storage: chrome.storage.local,
    originLocalStorage: null,
  });
  return runBoundaryEffect(
    Effect.gen(function* () {
      const preference = yield* loadStoredThemePreference({
        settings: { getLocalSetting: (key) => settings.get(key) },
        logger,
      });
      if (signal.aborted) return;
      const frontendApp = createPublicFrontendApp({
        runtimeConfig: createAppRuntimeConfig(),
        logger,
      });
      const mount = createMount({
        hostElementId: "memex-pdf-open-prompt-host",
        hostElementCss: PDF_PAGE_HOST_CSS,
        containerElementId: "memex-pdf-open-prompt-container",
      });
      mount.container.className = shadowRootIsolationVariants({
        touchPassthrough: false,
      });
      const applyTheme = () =>
        applyUIThemeToDocument(resolveUIThemePreference(preference), {
          target: mount.shadow,
        });
      applyTheme();
      const stopFollowingTheme = subscribeToSystemUIThemeChange(applyTheme);
      const root = createRoot(mount.container);
      const pdfReader = new BackgroundPdfReaderService({
        runtime: chrome.runtime,
      });
      const remove = () => {
        signal.removeEventListener("abort", remove);
        stopFollowingTheme();
        root.unmount();
        frontendApp.dispose();
        mount.remove();
      };
      signal.addEventListener("abort", remove);
      frontendApp.start();
      root.render(
        <FrontendAppProvider app={frontendApp.app}>
          <PdfOpenPrompt
            pdfUrl={pdfUrl}
            pdfReader={pdfReader}
            remove={remove}
            reportError={reportError}
          />
        </FrontendAppProvider>,
      );
    }),
  );
}
