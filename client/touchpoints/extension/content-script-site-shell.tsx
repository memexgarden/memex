import { Effect } from "effect";
import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import type { ContentScriptServices } from "@/features/core/live/services/content-script/types";
import { setupExtensionBackendProfileConfig } from "@/features/core/live/setup-extension-backend-profile-config";
import type {
  EarlyKey,
  InPageStandbyHandoff,
} from "@/features/in-page-ui/types";
import {
  createSiteShellInstance,
  type SiteShellInstance,
  type SocialSiteSetup,
} from "@/features/in-page-ui/ui/site-shell/site-shell-instance";
import { getSidebarRequestTarget } from "@/features/in-page-ui/ui/lazy-sidebar-shell/sidebar-request-target";
import { preloadSidebar } from "@/features/in-page-ui/ui/preload-sidebar";
import { createSiteShellUpgrade } from "@/features/in-page-ui/ui/site-shell/site-shell-upgrade";
import type { FullUiModule } from "@/features/in-page-ui/ui/site-shell/types";
import { isOpenPage } from "@/features/in-page-ui/utils/page-address";
import { initializeStoredBackendProfile } from "@/features/self-hosting/utils/extension/stored-backend-profile";
import {
  isFatalRpcRuntimeChannelError,
  WebExtensionRpcTransport,
} from "@/features/web-extension-rpc/utils/transports/web-extension";
import { createRpcClient } from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { createErrorReporter } from "./content-script-error-message";
import {
  followPageErrors,
  formatRpcErrorContext,
} from "./content-script-error-reports";
import { loadStoredThemePreference } from "./content-script-stored-theme";
import { isDefaultBlockedContentScriptUrl } from "./content-script-url-policy";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";

export interface SiteShellStartOptions {
  /** Loads the code of the full in-page UI, and starts nothing. */
  loadFullUi(): Promise<FullUiModule>;
  /** The app left, because Memex does not run on the address of now. */
  onBlockedAddress(): void;
  /** The keys from before the shell listens. The first call ends their wait. */
  takeEarlyKeys?(): EarlyKey[];
  /** The standby that started the shell, on a page that began without it. */
  standby?: InPageStandbyHandoff;
}

export interface SiteShellHandle {
  /** Takes the whole app off the page. */
  dispose(): void;
}

interface PageGlobal {
  __memex_content_script_running?: boolean;
  __memex_cleanup?: (() => void) | undefined;
}

setupExtensionBackendProfileConfig();

function setupSocialSite(setup: SocialSiteSetup): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const social = yield* Effect.tryPromise({
      try: () => import("./content-script-social-interactions"),
      catch: (error) => error,
    });
    // Both read only the site logic from the services.
    const services = setup.services as ContentScriptServices;
    yield* Effect.tryPromise({
      try: () => social.setupTwitterInteractions({ ...setup, services }),
      catch: (error) => error,
    });
    yield* Effect.tryPromise({
      try: () => social.setupInstagramInteractions({ ...setup, services }),
      catch: (error) => error,
    });
  });
}

/**
 * Shows the buttons that Memex adds to a site. The full in-page UI attaches to
 * this small app when the person or the page needs it.
 */
export async function startSiteShell({
  loadFullUi,
  onBlockedAddress,
  takeEarlyKeys,
  standby,
}: SiteShellStartOptions): Promise<SiteShellHandle> {
  const global = globalThis as PageGlobal;
  const logger = new ConsoleLoggerService({ minLevel: "debug" });
  const reportError = createErrorReporter(logger);
  let instance: SiteShellInstance | undefined;
  let isDisposed = false;
  const cleanups: (() => void)[] = [];

  global.__memex_cleanup?.();
  const dispose = () => {
    if (isDisposed) return;
    isDisposed = true;
    for (const cleanup of cleanups.splice(0)) cleanup();
    upgrade?.stop();
    instance?.remove();
    if (global.__memex_cleanup !== dispose) return;
    delete global.__memex_content_script_running;
    delete global.__memex_cleanup;
  };
  let upgrade: ReturnType<typeof createSiteShellUpgrade> | undefined;
  global.__memex_content_script_running = true;
  global.__memex_cleanup = dispose;

  const createBackground = () => {
    const transport = new WebExtensionRpcTransport({
      enableFatalRuntimeChannelCircuitBreaker: true,
      // The full in-page UI answers calls with it. Those wait until it can.
      get runtimeEvents() {
        return upgrade?.runtimeEvents ?? standby?.runtimeEvents;
      },
      onError: (error, context) => {
        // The next use tells the person that Memex was updated.
        if (!isFatalRpcRuntimeChannelError(error)) {
          reportError(
            error,
            formatRpcErrorContext({ prefix: "cs-rpc-failure:", ...context }),
          );
        }
        // Before that UI is there, a message would load it.
        if (!upgrade?.isReady()) return;
        instance?.logic.events.emitDetached({
          type: "showError",
          errorCategory: "yellow",
          message:
            error instanceof Error
              ? error.message
              : "An unknown error occurred",
        });
      },
    });
    return {
      bgModules: createRpcClient<BackgroundModuleRemoteInterfaces>(transport),
      transport,
    };
  };

  const start = Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => initializeStoredBackendProfile(),
      catch: (error) => error,
    });
    if (isDisposed) return { dispose };
    const runtimeConfig = createAppRuntimeConfig();
    const first = createBackground();
    const themePreference = yield* loadStoredThemePreference({
      settings: first.bgModules.settings,
      logger,
    });
    if (isDisposed) {
      first.transport.destroy();
      return { dispose };
    }

    const showShell = (
      { bgModules, transport } = createBackground(),
      takePageStatus?: InPageStandbyHandoff["takePageStatus"],
    ) => {
      const shown = createSiteShellInstance({
        bgModules,
        transport,
        keyboardShortcuts: standby?.keyboardShortcuts,
        siteButtons: standby?.siteButtons,
        standbyTrigger: standby?.trigger,
        logger,
        runtimeConfig,
        themePreference,
        takePageStatus,
        setupSocialSite,
        reportError,
        onCarriedEvent: (event) => upgrade?.handleCarriedEvent(event),
        onFullRuntimeEvent: (event) => upgrade?.handleFullRuntimeEvent(event),
        onPageNeedsFullRuntime: () => upgrade?.request("page"),
        onPageSettings: (settings) => upgrade?.setPageSettings(settings),
        onSaveEvent: (event) => upgrade?.handleSaveEvent(event),
        openAddCredits: () =>
          upgrade?.runInFullLogic((ui) => ui.openAddCreditsFromReminder()),
        openSaveTagPicker: () => {
          const saveId = getShownSaveId();
          upgrade?.runInFullLogic((ui) => {
            // The message can be about a later save when this runs.
            if (getShownSaveId() === saveId) ui.openSaveNotificationTagPicker();
          });
        },
      });
      const getShownSaveId = () => {
        const message = shown.logic.state.saveNotification;
        return message && "saveRequest" in message
          ? message.saveRequest?.id
          : undefined;
      };
      shown.logic.events.listen((event) => {
        if (event.type === "sidebarPreloadRequested") {
          void loadFullUi().catch(() => undefined);
          preloadSidebar(bgModules.errorHandling, event.target);
        }
        // The view of the sidebar loads beside the full UI, not after it.
        const target = getSidebarRequestTarget(event);
        if (target != null) preloadSidebar(bgModules.errorHandling, target);
        if (
          event.type === "page_urlChanged" &&
          isDefaultBlockedContentScriptUrl(window.location.href)
        ) {
          dispose();
          onBlockedAddress();
        }
      });
      bgModules.settings.events.listen((event) => {
        // The transport can wrap an event, and its type does not tell it.
        const { args, type } = event as { args?: unknown[]; type: string };
        const change = (type === "RPC_EVENT" ? args?.[0] : event) as
          { type?: string } | undefined;
        if (change?.type === "uninstall") dispose();
      });
      instance = shown;
      return shown;
    };

    upgrade = createSiteShellUpgrade({
      runtime: (standby?.runtimeEvents ??
        chrome.runtime) as typeof chrome.runtime,
      isConnected: () => Boolean(chrome.runtime?.id),
      getShell: () => {
        if (!instance) throw new Error("The site shell did not start");
        return instance.logic;
      },
      createToolbar: (look, onPress) =>
        runBoundaryEffect(
          Effect.gen(function* () {
            const { createStandbyToolbar } = yield* Effect.tryPromise({
              try: () => import("./content-script-toolbar"),
              catch: (error) => error,
            });
            return createStandbyToolbar(look, onPress);
          }),
        ),
      attachFullUi: (steps) =>
        Effect.gen(function* () {
          const { attachInPageUi } = yield* Effect.tryPromise({
            try: loadFullUi,
            catch: (error) => error,
          });
          if (isDisposed || !instance) return;
          const attachment = instance.createAttachment(steps, dispose);
          yield* Effect.tryPromise({
            try: () => attachInPageUi(attachment),
            catch: (error) => error,
          });
        }),
      restartShell: () => {
        instance?.remove();
        showShell();
      },
      dispose,
      reportError,
    });
    const shell = showShell(first, standby?.takePageStatus);
    cleanups.push(
      followPageErrors(({ context, error, errorClass }) =>
        reportError(error, context, errorClass),
      ),
    );
    for (const key of takeEarlyKeys?.() ?? []) {
      shell.logic.keepEarlyKey(key);
    }
    const passedSelection = standby?.passOnSelection?.();
    if (passedSelection) upgrade.adoptSelection(passedSelection);
    // What waited in the standby comes to the shell, which knows what loads.
    standby?.handleToolbarReady(shell.logic.events, isOpenPage);
    standby?.handleUiReady(shell.logic.events, isOpenPage);
    return { dispose };
  }).pipe(Effect.onError(() => Effect.sync(dispose)));
  return runBoundaryEffect(start);
}
