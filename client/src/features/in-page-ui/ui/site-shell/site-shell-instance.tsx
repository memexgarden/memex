import { Effect } from "effect";
import type { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ContentScriptEvent } from "@/features/core/live/content-script/events";
import { InitializationCancelledError } from "@app/common/features/core/logic/logic";
import type { ClientRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { createSettingsGlobalPlugin } from "@/features/app-runtime/ui/create-settings-global-plugin";
import { getUIFrontendRuntime } from "@/features/core/live/ui/frontend-app-runtime";
import type { ContentScriptServices } from "@/features/core/live/services/content-script/types";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import { holdVideoMenuUse } from "@/features/media-transcription/ui/video-action-menu/hold-video-menu-requests";
import { bindScrollbarPreference } from "@/features/ui-scrollbars/utils/preference";
import {
  applyUIThemeToDocument,
  type UIThemePreference,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import type { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import type { InPageStandbyHandoff } from "../../types";
import { mountComponent, renderComponent } from "../shadow-dom-container";
import { createMount } from "../shadow-dom-mount";
import { AttachedEventEmitter } from "./attached-event-emitter";
import { isWaitingEvent } from "./site-shell-events";
import { createSiteShellGlobalAdapter } from "./site-shell-global-adapter";
import { SiteShellLogic, type SiteShellLogicDeps } from "./site-shell-logic";
import { SiteShellRoot, type SiteShellRootProps } from "./site-shell-root";
import { createSiteShellServices } from "./site-shell-services";
import {
  connectSiteLogics,
  createSiteShellSiteLogics,
} from "./site-shell-site-logics";
import type { SiteShellUpgradeSteps } from "./site-shell-upgrade";
import type {
  SiteShellAttachment,
  SiteShellBackground,
  SiteShellServices,
} from "./types";

/** A call of the background ends, or fails, in this time. */
const WRITE_TIMEOUT = "30 seconds";
/** A save can wait for the server to read the post. */
const SAVE_TIMEOUT = "3 minutes";

export interface SocialSiteSetup {
  bgModules: SiteShellBackground;
  globalLogic: ContentScriptGlobalUILogic;
  services: SiteShellServices;
  logger: ConsoleLoggerService;
  isDisposed: () => boolean;
  addCleanup: (cleanup: () => void | Promise<void>) => void;
}

interface SiteShellInstanceOptions
  extends
    Pick<
      SiteShellLogicDeps,
      | "onCarriedEvent"
      | "onFullRuntimeEvent"
      | "onPageNeedsFullRuntime"
      | "onPageSettings"
      | "onSaveEvent"
      | "takePageStatus"
      | "themePreference"
    >,
    Pick<
      SiteShellRootProps,
      "openAddCredits" | "openSaveTagPicker" | "standbyTrigger"
    > {
  bgModules: SiteShellBackground;
  /** Its end also ends the calls of `bgModules`. */
  transport: WebExtensionRpcTransport;
  keyboardShortcuts: InPageStandbyHandoff["keyboardShortcuts"];
  siteButtons: InPageStandbyHandoff["siteButtons"];
  logger: ConsoleLoggerService;
  runtimeConfig: ClientRuntimeConfig;
  setupSocialSite(setup: SocialSiteSetup): Effect.Effect<void, unknown>;
  reportError(error: unknown, context: string): void;
}

/** One run of the shell: its Logic, its services and its place on the page. */
export function createSiteShellInstance(options: SiteShellInstanceOptions) {
  const { bgModules, logger, reportError } = options;
  const removal = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  const services = createSiteShellServices({
    bgModules,
    keyboardShortcuts: options.keyboardShortcuts,
    logger,
    runtimeConfig: options.runtimeConfig,
  });
  const mount = createMount({
    hostElementId: "memex-in-page-ui-host",
    containerElementId: "memex-in-page-ui-container",
  });
  const connect = Effect.suspend(() => {
    connectSiteLogics({ globalLogic, services, signal: removal.signal });
    if (!services.twitter && !services.instagram) return Effect.void;
    return options.setupSocialSite({
      bgModules,
      globalLogic,
      services,
      logger,
      isDisposed: () => removal.signal.aborted,
      addCleanup: (cleanup) => {
        cleanups.push(cleanup);
      },
    });
  });
  const logic = new SiteShellLogic({
    ...createSiteShellSiteLogics({
      bgModules,
      services,
      siteButtons: options.siteButtons,
    }),
    bgModules,
    services,
    connectSiteLogics: () => connect,
    createSettingsPlugin: (getHost) =>
      createSettingsGlobalPlugin({ deps: { bgModules, services }, getHost }),
    themePreference: options.themePreference,
    getThemeTarget: () => (removal.signal.aborted ? null : mount.shadow),
    takePageStatus: options.takePageStatus,
    onCarriedEvent: options.onCarriedEvent,
    onFullRuntimeEvent: options.onFullRuntimeEvent,
    onPageNeedsFullRuntime: options.onPageNeedsFullRuntime,
    onPageSettings: options.onPageSettings,
    onSaveEvent: options.onSaveEvent,
  });
  const takeHeldVideoMenuUse = holdVideoMenuUse(logic.events);
  const { attach, globalLogic, closeTopOverlay } =
    createSiteShellGlobalAdapter(logic);
  cleanups.push(
    services.globalUIBrowser.listenToKeydown((event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!closeTopOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
    }),
  );
  applyUIThemeToDocument(logic.state.colorTheme, { target: mount.shadow });
  cleanups.push(bindScrollbarPreference(logic.plugins.settings, mount.host));
  logic.initialize().catch((error: unknown) => {
    if (error instanceof InitializationCancelledError) return;
    reportError(error, "site-shell:initialize");
  });
  const { app } = getUIFrontendRuntime({
    bgModules,
    events: logic.events,
    globalLogic,
    services: services as ContentScriptServices,
  } as Parameters<typeof getUIFrontendRuntime>[0]);
  let shown = { hasFullUi: false, hasTrigger: true };
  const createRootElement = () => (
    <SiteShellRoot
      shell={logic}
      globalLogic={globalLogic}
      bgModules={bgModules}
      services={services}
      shadowRoot={mount.shadow}
      openAddCredits={options.openAddCredits}
      openSaveTagPicker={options.openSaveTagPicker}
      standbyTrigger={options.standbyTrigger}
      siteButtons={options.siteButtons}
      takeHeldVideoMenuUse={takeHeldVideoMenuUse}
      {...shown}
    />
  );
  const root = mountComponent(mount, createRootElement(), app);
  const show = (changes: Partial<typeof shown>) => {
    if (removal.signal.aborted) return;
    shown = { ...shown, ...changes };
    renderComponent(root, mount, createRootElement(), app);
  };
  const hasTriggerFocus = () =>
    mount.shadow.activeElement?.closest("[data-memex-shell-trigger]") != null;

  const close = Effect.gen(function* () {
    yield* Effect.all(
      [
        Effect.sleep(WRITE_TIMEOUT),
        Effect.promise(() => logic.waitForPendingSaves()).pipe(
          Effect.timeoutOption(SAVE_TIMEOUT),
        ),
      ],
      { concurrency: "unbounded" },
    );
    yield* Effect.tryPromise({
      try: () => logic.cleanup(),
      catch: (error) => error,
    });
  }).pipe(
    Effect.ensuring(Effect.sync(() => options.transport.destroy())),
    Effect.catch((error) =>
      Effect.sync(() =>
        logger.error("Failed to close the site shell", { error }),
      ),
    ),
  );
  /** One failed cleanup neither stops nor hides the others. */
  const runCleanups = Effect.suspend(() =>
    Effect.forEach(
      cleanups.toReversed(),
      (cleanup) =>
        Effect.tryPromise({
          try: async () => cleanup(),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => reportError(error, "site-shell:remove")),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    ),
  );

  return {
    logic,
    /** What the full in-page UI needs to run in this app. */
    createAttachment(
      steps: SiteShellUpgradeSteps,
      dispose: () => void,
    ): SiteShellAttachment {
      const events = new AttachedEventEmitter(logic.events, isWaitingEvent);
      return {
        app: {
          ...logic.store,
          events: events as EventEmitter<ContentScriptEvent>,
          get state() {
            return logic.state;
          },
          takeOver: () => logic.takeOver(),
        },
        handleStart: steps.handleStart,
        bgModules,
        transport: options.transport,
        services,
        settings: logic.plugins.settings,
        mount,
        logger,
        signal: removal.signal,
        addCleanup: (cleanup) => {
          cleanups.push(cleanup);
        },
        trigger: {
          isRevealed: steps.isRibbonWaiting,
          release: () => {
            const hasFocus = hasTriggerFocus();
            show({ hasTrigger: false });
            return { hasFocus, isSpaceDown: false };
          },
        },
        openSaveTagPicker: options.openSaveTagPicker,
        handleUiMounted: () => show({ hasFullUi: true }),
        handleToolbarReady: () => steps.handleToolbarReady(events.late),
        handleToolbarShown: steps.handleToolbarShown,
        handleUiReady: (full) => {
          attach(full);
          events.stopWaiting();
          steps.handleUiReady(events.late, full);
          show({ hasTrigger: false });
          logic.runEarlyKeys();
        },
        dispose,
      };
    },
    /** Takes the app off the page. What the person saved goes on. */
    remove(): void {
      if (removal.signal.aborted) return;
      removal.abort();
      logic.release();
      // The Logic can be missing still, and its next run adds its own.
      options.siteButtons?.remove();
      root.unmount();
      mount.remove();
      void runBoundaryEffect(runCleanups);
      void runBoundaryEffect(close);
    },
  };
}

export type SiteShellInstance = ReturnType<typeof createSiteShellInstance>;
