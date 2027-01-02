import { ResponsiveToastProvider } from "@/features/core/ui/components/responsive-toast-provider";
import {
  lazy,
  Suspense,
  useSyncExternalStore,
  type ComponentType,
} from "react";

import { CSContextProvider } from "@/features/core/live/ui/content-script-context-provider";
import type { CSContextType } from "@/features/core/live/content-script/types";
import { FullScreenOverlayLogic } from "@/features/global-ui-state/ui/full-screen-overlay/logic";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import { useOverlay } from "@/features/core/ui/components/overlay";
import { MEMEX_POPOUT_PORTAL_ROOT_ATTRIBUTE } from "@/features/core/ui/components/overlay/environment";
import { OverlayProvider } from "@/features/in-page-ui/ui/overlay-provider";
import { MemexThemeProvider } from "@/features/ui-theme/ui/memex-theme-provider";
import { ExtUIContextProvider } from "@/features/core/live/ui/context-provider";
import { HostPageThemeLogic } from "@/features/ui-theme/ui/host-page-theme-logic";
import {
  getSystemUITheme,
  subscribeToSystemUIThemeChange,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { useIsMobile } from "@/features/core/ui/coss/use-media-query";
import { FontLoader } from "@/features/ui-theme/ui/font-loader";
import { LazyVideoActionMenu } from "@/features/media-transcription/ui/video-action-menu/lazy-video-action-menu";
import { ErrorBox } from "./error-box";
import { LazyHighlightingTooltip } from "./lazy-highlighting-tooltip";
import {
  PHONE_SHELL_BOTTOM_BAR_INSET,
  PHONE_SHELL_TOP_BAR_INSET,
} from "./phone-shell/types";
import type { InPageSidebarProps } from "./lazy-sidebar-shell/types";

import type {
  MobileBrowserNavigationControls,
  SidebarRuntimeRenderMode,
} from "@/features/in-page-ui/ui/sidebar-runtime/types";
import type { StandingSiteButtons } from "@/features/core/live/site-buttons/types";
import { getSocialVideoPostTypeForHost } from "@/features/social-media/utils/social-video-host";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { YouTubeInjection } from "@/features/core/live/ui/ui-capabilities";
import { isTwitterTimelineHost } from "@/features/core/utils/twitter-timeline-url";
import { useFullScreenOverlayState } from "@/features/core/ui/components/full-screen-overlay/state";
import { useLogic } from "@/features/core/logic/use-logic";
import { InPageUiRootLogic } from "./in-page-ui-root-logic";
import { shadowRootIsolationVariants } from "./shadow-root-isolation";
import type { StandbyTriggerHandoff, Tab } from "../types";
import {
  isYouTubeWatchLocation,
  resolveKindleImportMarketplaceDomain,
} from "../utils/site-location";
import type { MobilePageHelperSidebarOpener } from "@/features/in-page-ui/ui/page-helper/types";

export type LinkedInPostTagPickerBridgeComponent = ComponentType<
  Pick<CSContextType, "bgModules" | "events">
>;

export interface Props extends Omit<CSContextType, "globalState"> {
  renderMode?: SidebarRuntimeRenderMode;
  mobileBrowserNavigation?: MobileBrowserNavigationControls;
  defaultSidebarMode?: "overlay" | "sideBySide";
  defaultSidebarTab?: Tab;
  defaultSidebarQueryMode?: "search" | "ask";
  useDocumentFlowSidepanel?: boolean;
  suppressLoadStateReinitialize?: boolean;
  forceInitialSidebarOpen?: boolean;
  forceMobileSidebarLayout?: boolean;
  forceDesktopSidebarLayout?: boolean;
  onMobileUiReady?: () => void;
  onSidebarReady?: () => void;
  onToolbarReady?: () => void;
  onToolbarShown?: () => number | null;
  /** Reveal and keyboard state of the corner button before this UI. */
  standbyTrigger?: StandbyTriggerHandoff;
  /** The buttons of the site from before this UI. */
  siteButtons?: StandingSiteButtons;
  /** The signal aborts when the page shows no more errors. */
  onErrorListenerReady?: (signal: AbortSignal) => void;
  renderLinkedInPostTagPickerBridge?: LinkedInPostTagPickerBridgeComponent;
  /**
   * The sidebar (`./sidebar`). The caller passes it, so a runtime can load
   * it lazily instead of with the rest of the in-page UI. The mobile page
   * helper passes none: its sidebar is the sidebar view.
   */
  SidebarComponent?: ComponentType<InPageSidebarProps>;
  SelectionTooltip?: typeof LazyHighlightingTooltip;
  /** False when the small in-page app shows the buttons of the site. */
  showsSiteParts?: boolean;
  /** Tags the post of the save message. It can wait for the full Logic. */
  openSaveTagPicker?: () => void;
  onFullCapabilitiesLoaded?: InPageSidebarProps["onFullCapabilitiesLoaded"];
  /**
   * The mobile page helper on a third-party page. Actions that need the
   * user's library or account (tags, credits, support) open the sidebar
   * view instead.
   */
  mobilePageHelper?: MobilePageHelperSidebarOpener;
}

const lazyNamed = <P,>(load: () => Promise<ComponentType<P>>) =>
  lazy(async () => ({ default: await load() }));

// Every page can show these two, so a failed load must not end the in-page UI.
const SaveNotification = lazySurface(
  async () => (await import("./save-notification")).SaveNotification,
);

const FullScreenOverlayFrame = lazySurface(
  async () =>
    (await import("@/features/core/ui/components/full-screen-overlay/frame"))
      .FullScreenOverlayFrame,
);

const KindleLoginCompleteOverlay = lazyNamed(
  async () =>
    (
      await import("@/features/kindle-import/ui/content-script/login-complete-overlay")
    ).KindleLoginCompleteOverlay,
);

const KindleNotebookSyncButton = lazyNamed(
  async () =>
    (
      await import("@/features/kindle-import/ui/content-script/notebook-sync-button")
    ).KindleNotebookSyncButton,
);

const VideoTranscription = lazyNamed(
  async () =>
    (await import("@/features/media-transcription/ui/video-actionbutton"))
      .VideoTranscription,
);

function getSystemDarkModeSnapshot(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    getSystemUITheme() === "dark"
  );
}

export const InPageUiRoot = (props: Props) => {
  const {
    globalLogic,
    SidebarComponent,
    mobilePageHelper,
    SelectionTooltip = LazyHighlightingTooltip,
    showsSiteParts = true,
  } = props;
  const globalState = useLogicState(globalLogic);
  const { logic, state } = useLogic({
    LogicClass: InPageUiRootLogic,
    deps: {},
    inputs: {
      accountLoadState: globalState.loadState,
      onSidebarReady: props.onSidebarReady,
    },
  });
  // A destructured callback ref keeps React Compiler from treating `logic` as a ref.
  const { setPortalRoot } = logic;
  const { fullScreenOverlayRegistry } = props.uiCapabilities.inPageUi;
  const settingsState = useLogicState(props.globalLogic.plugins.settings);
  const currentContentEntityType =
    resolveCurrentContentEntity(globalState)?.type;
  const colorTheme = globalState.colorTheme;
  const isTutorialDomain = globalState.isTutorialDomain;
  const saveNotification = globalState.saveNotification;
  const saveNotificationTagPicker = globalState.saveNotificationTagPicker;
  const kindleImportLoginCompleteOverlay =
    globalState.kindleImportLoginCompleteOverlay;
  const kindleImportNotebookSyncButton =
    globalState.kindleImportNotebookSyncButton;
  const saveNotificationTagShortcut =
    settingsState.settings?.shortcuts.actions.find(
      (action) => action.id === "addTag" && action.config.enabled,
    )?.config.shortcut;
  const LinkedInPostTagPickerBridge = props.renderLinkedInPostTagPickerBridge;
  const isBrowser = typeof window !== "undefined";
  const isOnSite = showsSiteParts && isBrowser;
  const isSocialVideoHost =
    isOnSite && getSocialVideoPostTypeForHost(window.location.hostname) != null;
  const isViewerFrame = props.renderMode === "viewer-frame";
  const isMobile = useIsMobile();
  // The frame knows its own width, not whether the reader draws its bottom bar.
  // The width that moves messages to the bottom also leaves room for that bar.
  const hasBottomBar =
    props.renderMode === "mobile-browser" || (isViewerFrame && isMobile);
  const shouldRenderYoutubeInjection =
    (showsSiteParts &&
      (currentContentEntityType === "youtube" ||
        currentContentEntityType === "youtubeShorts")) ||
    (props.renderMode === "mobile-browser" &&
      (isYouTubeWatchLocation(props.mobileBrowserNavigation?.url, {
        includeEmbed: true,
      }) ||
        isYouTubeWatchLocation(undefined, { includeEmbed: true })));
  const fullScreenOverlay = useFullScreenOverlayState(
    props.globalLogic.fullScreenOverlayStore,
  );
  const { logic: fullScreenLogic } = useLogic({
    LogicClass: FullScreenOverlayLogic,
    deps: { globalLogic: props.globalLogic },
    inputs: {
      dismissible: fullScreenOverlay?.dismissible,
      closing: fullScreenOverlay?.closing,
    },
  });
  const fullScreenBinding = useOverlay({
    kind: "dialog",
    documentSurface: "injected",
    isOpen: fullScreenOverlay != null,
    onClose: fullScreenLogic.handleClose,
    shouldClose: () =>
      fullScreenOverlay?.dismissible !== false &&
      !fullScreenLogic.getIsClosing(),
    disableOverlayRegistration: fullScreenOverlay?.dismissible === false,
    closeOnClickOutside:
      fullScreenOverlay?.dismissible !== false &&
      !fullScreenOverlay?.isClickThrough,
    deferClose: true,
    portalContainer: state.portalRoot ?? undefined,
    overlayHandlers: {
      registerOverlay: fullScreenLogic.registerOverlay,
      unregisterOverlay: fullScreenLogic.unregisterOverlay,
      getOverlayZIndex: fullScreenLogic.getOverlayZIndex,
      shouldHandleEscape: fullScreenLogic.shouldHandleEscape,
    },
  });
  const FullScreenContent = fullScreenOverlay
    ? fullScreenOverlayRegistry[fullScreenOverlay.type]
    : null;
  const isKindleImportPopupOverlay =
    kindleImportLoginCompleteOverlay?.displayMode === "popup";
  const hasSidebar =
    SidebarComponent != null && !isViewerFrame && !isKindleImportPopupOverlay;
  const shouldRenderKindleImportOverlay =
    kindleImportLoginCompleteOverlay != null;
  const { state: hostPageThemeState } = useLogic({
    LogicClass: HostPageThemeLogic,
    deps: {},
  });
  const hostPageTheme = hostPageThemeState.theme;
  const isSystemDarkMode = useSyncExternalStore(
    subscribeToSystemUIThemeChange,
    getSystemDarkModeSnapshot,
  );

  const defaultTheme =
    hostPageTheme === "unknown"
      ? isSystemDarkMode
        ? "dark"
        : "light"
      : hostPageTheme;

  return (
    <ExtUIContextProvider {...props} lifecycle="external">
      <CSContextProvider shadowRoot={props.shadowRoot}>
        <OverlayProvider>
          <MemexThemeProvider
            theme={colorTheme}
            defaultTheme={defaultTheme}
            cssVariableTarget={props.shadowRoot}
            iconsService={props.services.icons}
          >
            <FontLoader />
            <div
              ref={setPortalRoot}
              {...{
                [MEMEX_POPOUT_PORTAL_ROOT_ATTRIBUTE]: "true",
              }}
              className={shadowRootIsolationVariants({
                touchPassthrough:
                  props.renderMode === "mobile-browser" || isViewerFrame,
              })}
            >
              {hasSidebar ? (
                <SidebarComponent
                  {...props}
                  portalRoot={state.portalRoot ?? undefined}
                  initialMobileActionSidebarVisible={
                    props.mobileBrowserNavigation?.initialActionSidebarVisible
                  }
                  defaultTab={props.defaultSidebarTab}
                  defaultQueryMode={props.defaultSidebarQueryMode}
                  onSidebarReady={logic.handleSidebarReady}
                />
              ) : null}
              <SelectionTooltip
                {...props}
                portalRoot={state.portalRoot ?? undefined}
                isSidebarReady={hasSidebar ? state.isSidebarReady : undefined}
              />
              {shouldRenderYoutubeInjection ? (
                <YouTubeInjection
                  {...props}
                  viewerSourceUrl={
                    props.renderMode === "mobile-browser"
                      ? props.mobileBrowserNavigation?.url
                      : undefined
                  }
                  showTutorialActionBarFrame={isTutorialDomain}
                />
              ) : null}
              {isSocialVideoHost || (isOnSite && isTwitterTimelineHost()) ? (
                <>
                  <LazyVideoActionMenu />
                  {isSocialVideoHost ? (
                    <Suspense fallback={null}>
                      <VideoTranscription {...props} />
                    </Suspense>
                  ) : null}
                </>
              ) : null}
              <ResponsiveToastProvider
                portalContainer={state.portalRoot ?? undefined}
                // The sidebar and ribbon sit at the right edge.
                desktopPosition={"bottom-left"}
                // The save notification and the note editor sit at the top.
                mobilePosition={"bottom-center"}
                bottomInset={
                  hasBottomBar ? PHONE_SHELL_BOTTOM_BAR_INSET : undefined
                }
                isAboveOverlays
              >
                <ErrorBox
                  onListening={props.onErrorListenerReady}
                  onOpenHelpDesk={
                    mobilePageHelper
                      ? () => mobilePageHelper.openSidebar("menu")
                      : undefined
                  }
                />
              </ResponsiveToastProvider>
              {saveNotification || saveNotificationTagPicker ? (
                <SaveNotification
                  notification={saveNotification}
                  tagPicker={saveNotificationTagPicker}
                  topInset={
                    props.renderMode === "mobile-browser"
                      ? PHONE_SHELL_TOP_BAR_INSET
                      : undefined
                  }
                  onAddTag={
                    mobilePageHelper
                      ? // The sidebar tags the page, not a post of its feed.
                        undefined
                      : (props.openSaveTagPicker ??
                        props.globalLogic.openSaveNotificationTagPicker)
                  }
                  onTagSelected={props.globalLogic.selectSaveNotificationTag}
                  onCloseTagPicker={
                    props.globalLogic.closeSaveNotificationTagPicker
                  }
                  onInteractionChange={
                    props.globalLogic.setSaveNotificationInteraction
                  }
                  tagShortcut={saveNotificationTagShortcut}
                  onClose={() => props.globalLogic.hideSaveNotification()}
                  onAddCredits={
                    mobilePageHelper
                      ? () => mobilePageHelper.openSidebar("menu")
                      : () => props.globalLogic.openAddCreditsFromReminder()
                  }
                />
              ) : null}
              {LinkedInPostTagPickerBridge ? (
                <Suspense fallback={null}>
                  <LinkedInPostTagPickerBridge
                    bgModules={props.bgModules}
                    events={props.events}
                  />
                </Suspense>
              ) : null}
              {shouldRenderKindleImportOverlay ? (
                <Suspense fallback={null}>
                  <KindleLoginCompleteOverlay
                    bgModules={props.bgModules}
                    bridgeService={props.services.kindleImportBridge}
                    initialLastSyncAt={
                      kindleImportLoginCompleteOverlay?.lastSyncAt
                    }
                    marketplaceDomain={
                      kindleImportLoginCompleteOverlay?.marketplaceDomain ??
                      resolveKindleImportMarketplaceDomain()
                    }
                    displayMode={kindleImportLoginCompleteOverlay?.displayMode}
                    portalContainer="shadow-root"
                    portalRoot={state.portalRoot ?? undefined}
                    onFirstSyncStarted={({ marketplaceDomain, syncsPerDay }) =>
                      props.globalLogic.showKindleImportNotebookSyncButton({
                        marketplaceDomain,
                        lastSyncAt: null,
                        status: "running",
                        syncsPerDay,
                      })
                    }
                    onClose={() =>
                      props.globalLogic.dismissKindleImportLoginComplete()
                    }
                  />
                </Suspense>
              ) : null}
              {kindleImportNotebookSyncButton && !isKindleImportPopupOverlay ? (
                <Suspense fallback={null}>
                  <KindleNotebookSyncButton
                    bgModules={props.bgModules}
                    bridgeService={props.services.kindleImportBridge}
                    lastSyncAt={kindleImportNotebookSyncButton.lastSyncAt}
                    marketplaceDomain={
                      kindleImportNotebookSyncButton.marketplaceDomain
                    }
                    notice={kindleImportNotebookSyncButton.notice}
                    status={kindleImportNotebookSyncButton.status}
                    syncsPerDay={kindleImportNotebookSyncButton.syncsPerDay}
                  />
                </Suspense>
              ) : null}
            </div>
            {fullScreenOverlay && state.portalRoot != null ? (
              <FullScreenOverlayFrame
                overlay={fullScreenOverlay}
                binding={fullScreenBinding}
                content={FullScreenContent ?? undefined}
                modal={false}
              />
            ) : null}
          </MemexThemeProvider>
        </OverlayProvider>
      </CSContextProvider>
    </ExtUIContextProvider>
  );
};
