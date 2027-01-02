import { useSyncExternalStore } from "react";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { CSContextProvider } from "@/features/core/live/ui/content-script-context-provider";
import { ExtUIContextProvider } from "@/features/core/live/ui/context-provider";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import { useLogic } from "@/features/core/logic/use-logic";
import { MEMEX_POPOUT_PORTAL_ROOT_ATTRIBUTE } from "@/features/core/ui/components/overlay/environment";
import {
  hasToastRequest,
  subscribeToToastRequests,
} from "@/features/core/ui/components/responsive-toast-provider/toast-requests";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { isTwitterTimelineHost } from "@/features/core/utils/twitter-timeline-url";
import type { ContentScriptServices } from "@/features/core/live/services/content-script/types";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import type { StandingSiteButtons } from "@/features/core/live/site-buttons/types";
import type { TakeHeldVideoMenuUse } from "@/features/media-transcription/ui/video-action-menu/hold-video-menu-requests";
import { getSocialVideoPostTypeForHost } from "@/features/social-media/utils/social-video-host";
import { FontLoader } from "@/features/ui-theme/ui/font-loader";
import { HostPageThemeLogic } from "@/features/ui-theme/ui/host-page-theme-logic";
import { MemexThemeProvider } from "@/features/ui-theme/ui/memex-theme-provider";
import {
  getSystemUITheme,
  subscribeToSystemUIThemeChange,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import type { StandbyTriggerHandoff } from "../../types";
import { InPageUiRootLogic } from "../in-page-ui-root-logic";
import { OverlayProvider } from "../overlay-provider";
import { shadowRootIsolationVariants } from "../shadow-root-isolation";
import type { SiteShellLogic } from "./site-shell-logic";
import type { SiteShellBackground, SiteShellServices } from "./types";

const YouTubeInjection = lazySurface(
  async () => (await import("../youtube-injections")).YouTubeInjection,
);
const SiteVideoActions = lazySurface(
  async () => (await import("./site-video-actions")).SiteVideoActions,
);
const SaveNotification = lazySurface(
  async () => (await import("../save-notification")).SaveNotification,
);
const ToastProvider = lazySurface(
  async () =>
    (await import("@/features/core/ui/components/responsive-toast-provider"))
      .ResponsiveToastProvider,
);
const SiteShellTrigger = lazySurface(
  async () => (await import("./site-shell-trigger")).SiteShellTrigger,
);

/** The shell shows no part that needs a capability of the app. */
const NO_CAPABILITIES = { inPageUi: {} } as ExtUICapabilities;

export interface SiteShellRootProps {
  shell: Pick<
    SiteShellLogic,
    "events" | "hideSaveNotification" | "setSaveNotificationInteraction"
  >;
  globalLogic: ContentScriptGlobalUILogic;
  bgModules: SiteShellBackground;
  services: SiteShellServices;
  shadowRoot: ShadowRoot;
  /** They run in the full in-page UI, which loads for them. */
  openSaveTagPicker: () => void;
  openAddCredits: () => void;
  /** The full in-page UI is on the page, and shows the messages itself. */
  hasFullUi: boolean;
  /** False when the corner button of the full UI shows. */
  hasTrigger: boolean;
  /** Tells whether the pointer waits for the button in its corner. */
  standbyTrigger: StandbyTriggerHandoff | undefined;
  /** The buttons of the site from before the shell. */
  siteButtons: StandingSiteButtons | undefined;
  takeHeldVideoMenuUse: TakeHeldVideoMenuUse;
}

/**
 * The buttons that Memex adds to the open site. They stay when the full in-page
 * UI comes, which shows everything else (`root.tsx`).
 */
export function SiteShellRoot({
  shell,
  globalLogic,
  bgModules,
  services,
  shadowRoot,
  openSaveTagPicker,
  openAddCredits,
  hasFullUi,
  hasTrigger,
  standbyTrigger,
  siteButtons,
  takeHeldVideoMenuUse,
}: SiteShellRootProps) {
  const globalState = useLogicState(globalLogic);
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const { state: hostPage } = useLogic({
    LogicClass: HostPageThemeLogic,
    deps: {},
  });
  const { logic: rootLogic, state: root } = useLogic({
    LogicClass: InPageUiRootLogic,
    deps: {},
    inputs: {
      accountLoadState: globalState.loadState,
      onSidebarReady: undefined,
    },
  });
  const { setPortalRoot } = rootLogic;
  const systemTheme = useSyncExternalStore(
    subscribeToSystemUIThemeChange,
    getSystemUITheme,
  );
  const hasToasts = useSyncExternalStore(
    subscribeToToastRequests,
    hasToastRequest,
  );
  const { hostname, href } = window.location;
  const contentType = resolveCurrentContentEntity(globalState)?.type;
  const isSocialVideoHost = getSocialVideoPostTypeForHost(hostname) != null;
  const { saveNotification } = globalState;
  const context = {
    events: shell.events,
    globalLogic,
    bgModules,
    services: services as ContentScriptServices,
    shadowRoot,
    uiCapabilities: NO_CAPABILITIES,
  };

  return (
    <ExtUIContextProvider {...context} lifecycle="external">
      <CSContextProvider shadowRoot={shadowRoot}>
        <OverlayProvider>
          <MemexThemeProvider
            theme={globalState.colorTheme}
            defaultTheme={
              hostPage.theme === "unknown" ? systemTheme : hostPage.theme
            }
            cssVariableTarget={shadowRoot}
            iconsService={services.icons}
          >
            <FontLoader />
            <div
              ref={setPortalRoot}
              {...{ [MEMEX_POPOUT_PORTAL_ROOT_ATTRIBUTE]: "true" }}
              className={shadowRootIsolationVariants({
                touchPassthrough: false,
              })}
            >
              {contentType === "youtube" || contentType === "youtubeShorts" ? (
                <YouTubeInjection />
              ) : null}
              {isSocialVideoHost || isTwitterTimelineHost() ? (
                <SiteVideoActions
                  context={{ ...context, siteButtons }}
                  hasTranscripts={isSocialVideoHost}
                  takeHeldMenuUse={takeHeldVideoMenuUse}
                />
              ) : null}
              {hasToasts && !hasFullUi ? (
                <ToastProvider
                  portalContainer={root.portalRoot ?? undefined}
                  // The corner button sits at the right edge.
                  desktopPosition="bottom-left"
                  mobilePosition="bottom-center"
                  isAboveOverlays
                >
                  {null}
                </ToastProvider>
              ) : null}
              {hasTrigger ? (
                <SiteShellTrigger
                  events={shell.events}
                  globalLogic={globalLogic}
                  standbyTrigger={standbyTrigger}
                  openRibbon={() =>
                    shell.events.emitDetached({
                      type: "sidebarOpen",
                      mode: "ribbon",
                    })
                  }
                />
              ) : null}
              {saveNotification && !hasFullUi ? (
                <SaveNotification
                  notification={saveNotification}
                  onAddTag={openSaveTagPicker}
                  onInteractionChange={shell.setSaveNotificationInteraction}
                  tagShortcut={
                    settings?.shortcuts.actions.find(
                      ({ id, config }) => id === "addTag" && config.enabled,
                    )?.config.shortcut
                  }
                  onClose={shell.hideSaveNotification}
                  onAddCredits={openAddCredits}
                />
              ) : null}
            </div>
          </MemexThemeProvider>
        </OverlayProvider>
      </CSContextProvider>
    </ExtUIContextProvider>
  );
}
