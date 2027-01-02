import { useFrontendApp } from "@/features/core/ui/frontend-app-context";
import { YoutubeToolbarMenu } from "./youtube-toolbar-menu";
import {
  mobileActionButtonType,
  YoutubeMobileActionRow,
} from "./youtube-mobile-action-row";
import {
  YoutubeSaveVideoButton,
  YoutubeTranscriptButton,
} from "./youtube-save-and-transcript-buttons";
import { isContentEntitySaved } from "./is-content-entity-saved";
import { YoutubeSummarizeTooltip } from "./youtube-summarize-tooltip";
import {
  YoutubeAddNoteAction,
  YoutubeDesktopTimedActions,
} from "./youtube-timed-action-buttons";
import { DesktopPlaybackSpeedControl } from "./youtube-playback-speed-controls";
import { useYoutubeInjectionThemeSync } from "./use-youtube-injection-theme-sync";
import { useYoutubeMobileShellHeight } from "./use-youtube-mobile-shell-height";
import { useYoutubeActionBarZoomFit } from "./use-youtube-action-bar-zoom-fit";
import { PlayerButtonWrapperStyle } from "./player-button-wrapper-style";
import type { CSSProperties } from "react";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { Toolbar } from "@/features/core/ui/coss/toolbar";
import { getYoutubeActionTimes } from "./youtube-action-times";

import {
  Collapsible,
  CollapsiblePanel,
} from "@/features/core/ui/coss/collapsible";
import { createOverlayEnvironmentPortal } from "@/features/core/ui/components/overlay";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";

import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import {
  ExtUIContext,
  useUIContext,
} from "@/features/core/live/ui/context-provider";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import Icon from "@/features/core/ui/components/icon";
import { getInjectionShadowRoot } from "../host-shadow-root";
import { isLandingYoutubeDemoInjectionSurface } from "../../utils/youtube-injection-surface";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import { YouTubeInjectionLogic } from "./youtube-injection-logic";
import { YouTubeInjectionViewLogic } from "./youtube-injection-view-logic";

import type { ViewerYoutubeToolMode } from "@/features/content-viewer/types";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { getNativeTitle } from "@/features/core/utils/native-title";
import { useThemeState } from "@/features/ui-theme/ui/provider";
import { PlaybackSpeedSlider, VideoRangeSelector } from "./youtube-lazy-parts";

import type { SidebarRuntimeRenderMode } from "@/features/in-page-ui/ui/sidebar-runtime/types";

export interface Props {
  compactReader?: boolean;
  renderMode?: SidebarRuntimeRenderMode;
  showTutorialActionBarFrame?: boolean;
  initialToolMode?: ViewerYoutubeToolMode;
  contextOverride?: ExtUIContextType<ContentScriptGlobalUILogic>;
  viewerActionBarMountPoint?: HTMLElement | null;
  viewerSourceUrl?: string;
}

export const YouTubeInjection = (props: Props) => {
  if (props.contextOverride) {
    return (
      <ExtUIContext.Provider value={props.contextOverride}>
        <YouTubeInjectionContent {...props} context={props.contextOverride} />
      </ExtUIContext.Provider>
    );
  }

  return <YouTubeInjectionWithDefaultContext {...props} />;
};

const YouTubeInjectionWithDefaultContext = (props: Props) => {
  const context = useUIContext<ContentScriptGlobalUILogic>();
  return <YouTubeInjectionContent {...props} context={context} />;
};

const YouTubeInjectionContent = (
  props: Props & {
    context: ExtUIContextType<ContentScriptGlobalUILogic>;
  },
) => {
  const context = props.context;
  const { youtubeToolbarSession } = useFrontendApp().api;
  const { isDark } = useThemeState();
  const { logic, state } = useLogic({
    LogicClass: YouTubeInjectionLogic,
    deps: {
      youtubeToolbarSession,
      services: context.services,
      globalLogic: context.globalLogic,
      bgModules: context.bgModules,
      storage: context.storage,
    },
    inputs: {
      events: context.events,
      uiCapabilities: context.uiCapabilities,
      shadowRoot: context.shadowRoot,
      viewerActionBarMountPoint: props.viewerActionBarMountPoint ?? null,
      viewerSourceUrl: props.viewerSourceUrl,
    },
  });
  const injectionShadowRoot = state.mountPoint
    ? getInjectionShadowRoot(state.mountPoint)
    : undefined;
  const globalLogic = context.globalLogic;
  const globalState = useLogicState(globalLogic);
  const loadState = globalState.loadState;
  const csLoadState = globalState.csLoadState;
  const isTutorialDomain = globalState.isTutorialDomain;
  const deviceInfo = globalState.deviceInfo;
  const currentContentEntityType =
    resolveCurrentContentEntity(globalState)?.type;
  const isCurrentContentEntitySaved = isContentEntitySaved(globalState);
  const viewerYoutubeInjectionIntegration = state.viewerIntegration;
  const viewerOwnerDocument =
    props.viewerActionBarMountPoint?.ownerDocument ??
    viewerYoutubeInjectionIntegration?.ownerDocument;
  const isViewerYoutubeInjection =
    viewerYoutubeInjectionIntegration != null ||
    props.viewerActionBarMountPoint != null;
  const isYoutubeContentEntity =
    currentContentEntityType === "youtube" ||
    currentContentEntityType === "youtubeShorts";
  const isSaved = state.hasLocalSaveFeedback || isCurrentContentEntitySaved;
  const isLandingYoutubeDemo =
    typeof window !== "undefined" && isLandingYoutubeDemoInjectionSurface();
  const isYoutubeInjectionSurface =
    state.isYoutubePage === true ||
    state.hasVideoPlayer === true ||
    isLandingYoutubeDemo ||
    isViewerYoutubeInjection ||
    isTutorialDomain === true;
  const isContentScriptReady =
    state.hasVideoPlayer === true ||
    isViewerYoutubeInjection ||
    isLandingYoutubeDemo ||
    csLoadState === "success";
  const isYoutubeContentReady =
    isYoutubeInjectionSurface &&
    isContentScriptReady &&
    (isYoutubeContentEntity ||
      state.hasVideoPlayer === true ||
      isViewerYoutubeInjection ||
      isLandingYoutubeDemo);
  const isMemexUIReady = isYoutubeContentReady && loadState === "success";
  const isLandingPageDemo =
    isLandingYoutubeDemo ||
    (typeof window !== "undefined" &&
      (window as Window & { __memex_lp_injected?: boolean })
        .__memex_lp_injected === true);
  const isMobileInjection =
    deviceInfo?.isMobileAppWebView === true
      ? deviceInfo.presentation === "touch"
      : props.renderMode === "mobile-browser" ||
        deviceInfo?.isMobilePreview === true;
  const isOnYoutubePage =
    state.isYoutubePage &&
    !isViewerYoutubeInjection &&
    !isLandingPageDemo &&
    !isTutorialDomain;
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const toolbarHidden =
    isOnYoutubePage &&
    (state.toolbarHiddenForSession ||
      state.disableToolbarState === "running" ||
      settings?.inpageUi.find((item) => item.id === "youtubeToolbar")?.config
        ?.enabled === false);
  const isTimelineAlwaysShown = isMobileInjection || isViewerYoutubeInjection;
  const { logic: viewLogic, state: viewState } = useLogic({
    LogicClass: YouTubeInjectionViewLogic,
    deps: { injectionIdentity: logic.viewIdentity, youtubeToolbarSession },
    inputs: {
      isMemexUIReady,
      toolbarHidden,
      isOnYoutubePage,
      onTimelineStorageError: logic.reportTimelineStorageError,
      captureMenuLoadError: logic.captureMenuLoadError,
      showMenuLoadError: logic.showMenuLoadError,
      syncMountPoints: logic.syncMountPoints,
      openTranscriptInSidebar: logic.openTranscriptInSidebar,
      summarizeVideo: logic.summarizeVideo,
      isMobileInjection,
      isTimelineAlwaysShown,
      initialToolMode: props.initialToolMode,
    },
  });
  const { containerRef, actionBarFrameRef, actionBarRef } = viewLogic;
  const barPreload = useSidebarPreload(context.events);
  const playerButtonPreload = useSidebarPreload(context.events);
  const { actionBarZoom, mobileShellHeight } = viewState;
  const isWaitingForParts =
    ((isTimelineAlwaysShown || viewState.isTimelinePinned) &&
      !viewState.isTimelineLoadDone) ||
    (isMobileInjection && !viewState.isSpeedSliderLoadDone);
  const shouldRenderYoutubeInjectionUI =
    !isWaitingForParts &&
    (isMobileInjection ? isYoutubeContentReady : isMemexUIReady);
  const isToolModeInjection = props.initialToolMode != null;
  const isEmbedAddNoteDisabled =
    (isViewerYoutubeInjection || isLandingPageDemo) && !state.hasVideoStarted;
  const transcriptActionButtonType = mobileActionButtonType(false);

  const actionBarFollowsYoutubeTheme =
    globalState.colorThemePreference == null ||
    globalState.colorThemePreference === "system";

  useYoutubeInjectionThemeSync({
    state,
    isDark,
    actionBarFollowsYoutubeTheme,
    isOnYoutubePage,
  });

  const showMobileToolbar =
    isMobileInjection && !toolbarHidden && !isWaitingForParts;
  useYoutubeMobileShellHeight({
    state,
    isMobileInjection: showMobileToolbar,
    viewLogic,
  });

  useYoutubeActionBarZoomFit({
    state,
    isMobileInjection: showMobileToolbar,
    isSaved,
    viewLogic,
  });

  const actionTooltipPortalRoot = state.mountPoint ?? viewerOwnerDocument?.body;
  const rangeSelector = (
    <VideoRangeSelector
      compactReader={props.compactReader}
      onInteract={viewLogic.pinTimeline}
      onChange={logic.updateRange}
      onSeek={logic.jumpToTime}
      selection={state.timelineSelection}
      portalContainer={injectionShadowRoot}
      videoDuration={state.videoDuration}
      videoTime={state.videoTime}
    />
  );
  const toolbarMenu = isOnYoutubePage && (
    <YoutubeToolbarMenu
      isMobileInjection={isMobileInjection}
      logic={logic}
      viewLogic={viewLogic}
      anchor={viewState.toolbarMenuAnchor}
      Popup={viewState.ToolbarMenuPopup}
      portalContainer={injectionShadowRoot}
    />
  );
  const speedControl = (
    <PlaybackSpeedSlider
      isMobileInjection={isMobileInjection}
      playbackSpeed={state.playbackSpeed}
      setPlaybackSpeed={(speed) => logic.setPlaybackSpeed(speed)}
    />
  );
  const transcriptButton = (
    <YoutubeTranscriptButton
      events={context.events}
      variant={transcriptActionButtonType}
      isMobileInjection={isMobileInjection}
      logic={logic}
    />
  );

  const {
    currentTimestamp,
    noteTimestamp,
    addNoteTooltip,
    snapshotTooltip,
    summarizeScopeTooltip,
  } = getYoutubeActionTimes(state);
  const summarizeTooltip = (
    <YoutubeSummarizeTooltip summarizeScopeTooltip={summarizeScopeTooltip} />
  );

  if (toolbarHidden) return null;

  if (props.compactReader) {
    return state.mountPoint && !isWaitingForParts
      ? createOverlayEnvironmentPortal(
          rangeSelector,
          getInjectionShadowRoot(state.mountPoint),
        )
      : null;
  }

  return (
    <>
      <>
        <PlayerButtonWrapperStyle mountPoint={state.playerButtonMountPoint} />
        {shouldRenderYoutubeInjectionUI &&
          state.mountPoint &&
          state.isInterfaceVisible &&
          createOverlayEnvironmentPortal(
            <div
              ref={containerRef}
              dir="ltr"
              onPointerEnter={() => {
                viewLogic.setTimelineHovered(true);
                barPreload.onPointerEnter();
              }}
              onPointerLeave={() => {
                viewLogic.setTimelineHovered(false);
                barPreload.onPointerLeave();
              }}
              onPointerDown={barPreload.onPointerDown}
              onFocus={(event) => {
                viewLogic.handleTimelineFocus(event);
                barPreload.onFocus();
              }}
              onBlur={viewLogic.handleTimelineBlur}
              style={
                mobileShellHeight == null
                  ? undefined
                  : ({
                      "--memex-youtube-mobile-shell-height": `${mobileShellHeight}px`,
                    } as CSSProperties & {
                      "--memex-youtube-mobile-shell-height": string;
                    })
              }
              className={cn(
                `w-full min-h-0 flex flex-col overflow-hidden text-foreground ${isLandingPageDemo || isMobileInjection ? "my-0 h-full" : "my-3 h-auto"} ${isMobileInjection ? "max-h-full bg-background" : "max-h-none"}`,
                undefined,
              )}
            >
              {isMobileInjection && (
                <div className="flex-none bg-muted">{rangeSelector}</div>
              )}
              <div
                ref={actionBarFrameRef}
                style={
                  {
                    "--memex-youtube-action-bar-zoom": actionBarZoom,
                  } as CSSProperties & {
                    "--memex-youtube-action-bar-zoom": number;
                  }
                }
                className={cn(
                  `relative flex-none w-full box-border self-stretch  ${isMobileInjection ? "overflow-hidden @container max-h-15 border-b-0" : "overflow-visible @container max-h-none"} `,
                  undefined,
                )}
              >
                <Toolbar
                  ref={actionBarRef}
                  style={
                    isMobileInjection
                      ? {
                          zoom: "var(--memex-youtube-action-bar-zoom, 1)",
                        }
                      : undefined
                  }
                  className={
                    isMobileInjection
                      ? "box-border w-full max-h-15 items-center overflow-hidden origin-top-left"
                      : undefined
                  }
                >
                  {isMobileInjection ? (
                    <>
                      <YoutubeMobileActionRow
                        events={context.events}
                        addNoteAction={
                          <YoutubeAddNoteAction
                            events={context.events}
                            label="Note"
                            isMobile={true}
                            isEmbedAddNoteDisabled={isEmbedAddNoteDisabled}
                            addNoteTooltip={addNoteTooltip}
                            noteTimestamp={noteTimestamp}
                            actionTooltipPortalRoot={actionTooltipPortalRoot}
                            logic={logic}
                          />
                        }
                        transcriptButton={transcriptButton}
                        takeSnapshotLoadState={state.takeSnapshotLoadState}
                        snapshotTooltip={snapshotTooltip}
                        summarizeTooltip={summarizeTooltip}
                        actionTooltipPortalRoot={actionTooltipPortalRoot}
                        logic={logic}
                      />
                      {toolbarMenu}
                    </>
                  ) : (
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-y-1">
                      {!isToolModeInjection && !isViewerYoutubeInjection && (
                        <div className="flex min-w-max flex-1 items-center gap-1">
                          {isOnYoutubePage && (
                            <span
                              role="img"
                              aria-label="Memex"
                              className="ms-2 flex shrink-0"
                            >
                              <Icon icon="memexLogo" size={20} />
                            </span>
                          )}
                          <YoutubeSaveVideoButton
                            isSaved={isSaved}
                            logic={logic}
                          />
                        </div>
                      )}

                      <YoutubeDesktopTimedActions
                        events={context.events}
                        isViewerYoutubeInjection={isViewerYoutubeInjection}
                        snapshotTooltip={snapshotTooltip}
                        currentTimestamp={currentTimestamp}
                        takeSnapshotLoadState={state.takeSnapshotLoadState}
                        isEmbedAddNoteDisabled={isEmbedAddNoteDisabled}
                        addNoteTooltip={addNoteTooltip}
                        noteTimestamp={noteTimestamp}
                        summarizeTooltip={summarizeTooltip}
                        actionTooltipPortalRoot={actionTooltipPortalRoot}
                        logic={logic}
                      />

                      <div className="flex min-w-max flex-1">
                        {transcriptButton}
                      </div>

                      <div className="flex min-w-max flex-1 items-center gap-3">
                        <div className="min-w-28 flex-1">
                          <DesktopPlaybackSpeedControl
                            playbackSpeed={state.playbackSpeed}
                            setPlaybackSpeed={(speed) =>
                              logic.setPlaybackSpeed(speed)
                            }
                            speedControlsPinned={viewState.speedControlsPinned}
                            onToggleSpeedControls={
                              viewLogic.toggleSpeedControls
                            }
                          />
                        </div>
                        {toolbarMenu}
                      </div>
                      <Collapsible
                        open={
                          (isViewerYoutubeInjection ||
                            viewState.timelineOpen) &&
                          viewState.isTimelineLoadDone
                        }
                        className="contents"
                      >
                        <CollapsiblePanel className="basis-full min-w-0 motion-reduce:transition-none">
                          {rangeSelector}
                        </CollapsiblePanel>
                      </Collapsible>
                    </div>
                  )}
                </Toolbar>
              </div>
            </div>,
            getInjectionShadowRoot(state.mountPoint),
          )}
        {shouldRenderYoutubeInjectionUI &&
          isMobileInjection &&
          state.mobileSpeedControlAnchor &&
          createOverlayEnvironmentPortal(
            speedControl,
            getInjectionShadowRoot(state.mobileSpeedControlAnchor),
          )}
        {isMemexUIReady &&
          state.playerButtonMountPoint &&
          createOverlayEnvironmentPortal(
            <PlayerButton
              isBarShown={state.isInterfaceVisible}
              onClick={() => logic.toggleInterface()}
              preload={playerButtonPreload}
            />,
            getInjectionShadowRoot(state.playerButtonMountPoint),
          )}
      </>
    </>
  );
};

const PlayerButton = ({
  isBarShown,
  onClick,
  preload,
}: {
  isBarShown: boolean;
  onClick: () => void;
  preload: ReturnType<typeof useSidebarPreload>;
}) => (
  <ButtonComponent
    {...preload}
    title={getNativeTitle(
      isBarShown ? "Memex: Hide action bar" : "Memex: Show action bar",
    )}
    aria-label={
      isBarShown ? "Memex: Hide action bar" : "Memex: Show action bar"
    }
    variant="ghost"
    size="icon"
    className="ytp-button h-full align-top"
    onClick={(event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    }}
  >
    <Icon icon="memexLogo" size="20px" />
  </ButtonComponent>
);
