import { Effect, Fiber } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { createGlobalUIPluginFactories } from "@/features/app-runtime/ui/create-global-ui-plugin-factories";
import type { ContentScriptServices } from "@/features/core/live/services/content-script/types";
import { buildUIServices } from "@/features/core/live/services/content-script/ui-services";
import { waitForAbort } from "@/features/core/utils/cache-read";
import { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import { tryAsync } from "@/features/global-ui-state/ui/content-script-save-helpers";
import { createContainerInShadowRoot } from "@/features/in-page-ui/ui/shadow-dom-container";
import type { SiteShellAttachment } from "@/features/in-page-ui/ui/site-shell/types";
import { setupSelfHostedPairingContentBridge } from "@/features/self-hosting/utils/extension/pairing-content-bridge";
import { setupExtensionCommandContentBridge } from "@/features/web-extension-api/utils/content-script-command-bridge";
import { NativeWebMcpToolRegistrationService } from "@/features/webmcp/services/native-web-mcp-tool-registration-service";
import { mountBundledInPageUi } from "./content-script-bundled-ui";
import { showWaitingPermissionRequest } from "./content-script-permission-request";
import { addSideBySideStyles } from "./content-script-side-by-side-styles";
import { createSiteTools } from "./content-script-site-tools";
import { followUiReadiness } from "./content-script-ui-readiness";

interface PageGlobal {
  csServices?: unknown;
  bgModules?: unknown;
  globalLogic?: unknown;
}

/**
 * Adds the services of the full in-page UI to those of the small app. That app
 * keeps its own, because its buttons use them already.
 */
function extendServices({ bgModules, services: small }: SiteShellAttachment) {
  const services = small as ContentScriptServices;
  const full = buildUIServices({
    window,
    document,
    webExtAPIs: chrome,
    bgModules,
    runtimeConfig: small.runtimeConfig,
    getServices: () => services,
  });
  return Object.assign(services, {
    ...full,
    ...small,
    // The small app has only a part of it.
    contentExtraction: full.contentExtraction,
    webMcpToolRegistration: new NativeWebMcpToolRegistrationService({
      document,
      logger: small.logger,
    }),
  });
}

/**
 * Attaches the full in-page UI to the small app that shows the buttons of the
 * site. Both use one state, one stream of events and one place on the page, so
 * those buttons stay. `main` starts the same UI on a page without that app.
 */
export function attachInPageUi(attachment: SiteShellAttachment): Promise<void> {
  const cleanups: (() => void | Promise<void>)[] = [];
  const reportCleanupError = (error: unknown) =>
    attachment.logger.error("Failed to take the in-page UI away", { error });
  const cleanUp = async (): Promise<void> => {
    const pending: Promise<void>[] = [];
    for (const cleanup of cleanups.splice(0).toReversed()) {
      try {
        pending.push(
          Promise.resolve(cleanup()).then(() => undefined, reportCleanupError),
        );
      } catch (error) {
        reportCleanupError(error);
      }
    }
    await Promise.all(pending);
  };
  attachment.addCleanup(cleanUp);
  return runBoundaryEffect(
    attachEffect(attachment, cleanups).pipe(
      Effect.onError(() => Effect.promise(cleanUp)),
      // The app left the page, and took this UI with it.
      Effect.raceFirst(waitForAbort(attachment.signal)),
    ),
  );
}

function attachEffect(
  attachment: SiteShellAttachment,
  cleanups: (() => void | Promise<void>)[],
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const { app, bgModules, logger, mount, signal, trigger } = attachment;
    const global = globalThis as PageGlobal;
    const services = extendServices(attachment);
    cleanups.push(setupSelfHostedPairingContentBridge());
    cleanups.push(
      setupExtensionCommandContentBridge({
        runtime: chrome.runtime,
        onError: (error) =>
          bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "cs-command-bridge-origin-check",
              errorClass: "yellow",
            },
          }),
      }),
    );

    attachment.handleStart();
    const globalLogic = new ContentScriptGlobalUILogic({
      services,
      bgModules,
      rpcTransport: attachment.transport,
      attachedTo: app,
      createPluginFactories: (params) => ({
        ...createGlobalUIPluginFactories(params),
        settings: () => attachment.settings,
      }),
      initialInputs: {
        initialTheme: app.state.colorTheme,
        initialThemePreference: app.state.colorThemePreference,
        unmountContentScript: attachment.dispose,
      },
    });
    cleanups.push(() => globalLogic.cleanup());
    const siteTools = createSiteTools({ bgModules, globalLogic, services });
    globalLogic.setDocumentTitle(document.title);
    const globalInitialization = yield* Effect.forkChild(
      tryAsync(() => globalLogic.initialize()),
      { startImmediately: true },
    );

    const uiMount = createContainerInShadowRoot({
      mount,
      containerElementId: "memex-in-page-full-ui-container",
    });
    cleanups.push(() => uiMount.container.remove());
    cleanups.push(addSideBySideStyles());
    globalLogic.attachShadowRoot(mount.shadow);
    const readiness = followUiReadiness(globalLogic, {
      handleToolbarReady: attachment.handleToolbarReady,
      // The small app also waits for the start of the Logic, below.
      handleUiReady: () => {},
    });
    cleanups.push(readiness.stop);
    const ui = mountBundledInPageUi({
      events: globalLogic.events,
      globalLogic,
      bgModules,
      services,
      mount: uiMount,
      shadowRoot: mount.shadow,
      showsSiteParts: false,
      standbyTrigger: trigger,
      openSaveTagPicker: attachment.openSaveTagPicker,
      onSidebarReady: readiness.handleSidebarReady,
      onToolbarReady: readiness.handleToolbarReady,
      onToolbarShown: attachment.handleToolbarShown,
    });
    cleanups.push(() => ui.dispose());
    attachment.handleUiMounted();
    showWaitingPermissionRequest({
      globalLogic,
      localStorage: services.localStorage,
      logger,
      signal,
    });

    yield* Fiber.join(globalInitialization);
    cleanups.push(() => siteTools.unmount());
    siteTools.mount();
    Object.assign(global, { csServices: services, bgModules, globalLogic });
    cleanups.push(() => {
      delete global.csServices;
      delete global.bgModules;
      delete global.globalLogic;
    });
    yield* readiness.waitUntilReady;
    attachment.handleUiReady(globalLogic);
  });
}
