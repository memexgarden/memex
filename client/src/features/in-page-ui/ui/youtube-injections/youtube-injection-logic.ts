import { Effect } from "effect";
import {
  captureMenuLoadError,
  reportYoutubeError,
  showMenuLoadError,
} from "./youtube-error-report";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import { isYoutubeVideoEntityType } from "../../utils/youtube-injection-surface";
import {
  getCurrentViewerYoutubeInjectionIntegration,
  subscribeToViewerYoutubeInjectionIntegration,
} from "@/features/core/utils/youtube-injection-integration";
import { createYouTubeInjectionInitialState } from "./youtube-injection-initial-state";
import { createYoutubeMainMount } from "./youtube-main-mount";
import { takeYoutubeSnapshot } from "./youtube-snapshot";
import { openYoutubeTranscriptInSidebar } from "./youtube-transcript";
import {
  createYoutubeVideoCache,
  type YoutubeVideoMetadata,
} from "./youtube-video-cache";
import {
  addYoutubeNoteFromRange,
  summarizeYoutubeVideo,
  type SummarizeVideoOptions,
} from "./youtube-video-notes";
import { createYoutubePlayerSettings } from "./youtube-player-settings";
import { createYoutubeVideoSession } from "./youtube-video-session";
import { createYoutubeMissingElementReport } from "./youtube-missing-element-report";
import { createYoutubeMobileMount } from "./youtube-mobile-mount";
import { createYoutubeMountObserver } from "./youtube-mount-observer";
import { createYoutubePlayerButtonMount } from "./youtube-player-button-mount";
import { createYoutubeInjectionPage } from "./youtube-injection-page";
import type {
  YouTubeInjectionCore,
  YouTubeInjectionDeps,
  YouTubeInjectionLogicProps,
  YouTubeInjectionLogicState,
} from "./youtube-injection-types";

export class YouTubeInjectionLogic extends Logic<
  YouTubeInjectionDeps,
  YouTubeInjectionLogicState
> {
  readonly viewIdentity = Symbol();

  private readonly core: YouTubeInjectionCore = {
    deps: this.deps,
    getState: () => this.state,
    setState: (updates) => this.setState(updates),
    getSignal: () => this.signal,
    getInputs: () => this.currentInputs,
    executeTask: (name, task) => this.executeTask(name, task),
  };
  private readonly page = createYoutubeInjectionPage(this.core);
  private readonly playerSettings = createYoutubePlayerSettings({
    ...this.core,
    page: this.page,
    getPlayer: () => this.session.getPlayer(),
    getActiveVideoId: () => this.session.getActiveVideoId(),
    getGeneration: () => this.initGeneration,
    isCurrentGeneration: (generation) => this.isCurrentGeneration(generation),
    stopIfRuntimeContextInvalidated: () =>
      this.stopIfRuntimeContextInvalidated(),
    findPlayerIfDisconnected: () => {
      if (!this.session.isPlayerConnected()) {
        this.session.findVideoPlayer(this.initGeneration);
      }
    },
  });
  private readonly session = createYoutubeVideoSession({
    ...this.core,
    page: this.page,
    playerSettings: this.playerSettings,
    getGeneration: () => this.initGeneration,
    isCurrentGeneration: (generation) => this.isCurrentGeneration(generation),
    isCurrentYoutubeContent: () => this.isCurrentYoutubeContent(),
    checkMountPoints: () => this.checkMountPoints(),
  });
  private readonly videoCache = createYoutubeVideoCache({
    ...this.core,
    page: this.page,
    getPlayer: () => this.session.getPlayer(),
  });
  private readonly mainMount = createYoutubeMainMount({
    ...this.core,
    page: this.page,
  });
  private readonly mobileMount = createYoutubeMobileMount({
    ...this.core,
    page: this.page,
    mainMount: this.mainMount,
    isCurrentGeneration: (generation) => this.isCurrentGeneration(generation),
    isCurrentYoutubeContent: () => this.isCurrentYoutubeContent(),
    hasVideoPlayer: () => this.session.getPlayer() != null,
  });
  private readonly playerButton = createYoutubePlayerButtonMount({
    ...this.core,
    page: this.page,
    hasVideoPlayer: () => this.session.getPlayer() != null,
  });
  private readonly observer = createYoutubeMountObserver({
    getDocument: () => this.page.getDocument(),
    consumeInternalRemoval: (container) =>
      this.mainMount.consumeInternalRemoval(container),
    isCurrentGeneration: (generation) => this.isCurrentGeneration(generation),
    onPageChange: (generation) => {
      this.checkMountPoints();
      if (!this.session.isPlayerConnected()) {
        this.session.findVideoPlayer(generation);
      }
    },
  });

  private readonly missingElementReport = createYoutubeMissingElementReport({
    ...this.core,
    page: this.page,
    isToolbarHidden: () => this.toolbarHidden,
  });

  private connected = false;
  private disconnectEvents: (() => void) | null = null;

  connectInjection = (): (() => void) => {
    this.connected = true;
    void this.refreshVideoSession();
    return this.disconnectInjection;
  };

  private initGeneration = 0;
  private listenersSet = false;
  /** The video that was open at the last start of the session. */
  private sessionVideoId: string | null | undefined = null;
  /** The video whose range the person selected. */
  private rangeVideoId: string | null | undefined = null;

  private stopIfRuntimeContextInvalidated() {
    if (
      this.currentInputs.viewerSourceUrl != null ||
      this.page.getViewerIntegration() != null
    ) {
      return false;
    }

    if (!this.deps.services.webExtension.isRuntimeContextInvalidated()) {
      return false;
    }

    this.observer.disconnect();
    this.mobileMount.restoreAppStyles();
    this.mobileMount.restoreBodyStyles();
    return true;
  }

  constructor(deps: YouTubeInjectionDeps) {
    const props = deps.initialInputs;

    super({
      deps,
      initialState: createYouTubeInjectionInitialState(deps, props),
    });
  }

  async refreshVideoSession() {
    if (!this.connected) return;
    const generation = ++this.initGeneration;
    if (this.stopIfRuntimeContextInvalidated()) {
      return;
    }

    if (this.page.isMobile()) {
      this.mobileMount.cancelPending();
    }
    this.resetVideoSession();
    const { mountPoint, playbackSpeed, timelineSelection, videoDuration } =
      this.state;
    // The page also reports a video again when its data arrives.
    const openVideoId = this.getOpenVideoId();
    const isRangeOfOpenVideo =
      openVideoId != null && openVideoId === this.rangeVideoId;
    const isSameVideo =
      openVideoId != null && openVideoId === this.sessionVideoId;
    this.sessionVideoId = openVideoId;
    this.setState({
      ...createYouTubeInjectionInitialState(this.deps, this.currentInputs),
      ...(isRangeOfOpenVideo ? { timelineSelection } : {}),
      // Without the duration the timeline takes no drag.
      ...(isRangeOfOpenVideo || isSameVideo ? { videoDuration } : {}),
      // YouTube also reports an address that did not change. The bar stays on
      // the page, because a new place for it would show an empty bar first.
      ...(mountPoint?.isConnected && !this.page.isMobile()
        ? { mountPoint, playbackSpeed }
        : {}),
    });

    if (this.page.isYoutubePage() && !this.page.isEmbedSurface()) {
      try {
        this.setState({
          toolbarHiddenForSession:
            this.deps.youtubeToolbarSession.isToolbarHidden(),
        });
      } catch (error) {
        reportYoutubeError(this.core, {
          error,
          context: "youtube-toolbar-session-read",
          message:
            "Could not read the YouTube toolbar preference for this tab.",
        });
      }
    }

    if (!this.listenersSet) {
      this.disconnectEvents = this.currentInputs.events.listen((event) => {
        if (event.type === "page_urlChanged") {
          void this.refreshVideoSession();
        }
        if (event.type === "unloadContentScript") {
          this.removeInjectedUI();
        }
        if (event.type === "entityCreated" || event.type === "entityUpdated") {
          this.videoCache.applySaveFeedback(event.entity);
        }
        if (event.type === "__deprecated_currentContentEntityUpdated") {
          if (this.isCurrentYoutubeContent()) {
            void this.refreshVideoSession();
          } else {
            this.removeInjectedUI();
          }
        }
        if (event.type === "youtubeTimestampReferenceRequested") {
          if (this.shouldBlockEmbedNoteUntilPlayback()) {
            this.currentInputs.events.emitDetached({
              type: "showError",
              errorCategory: "red",
              message: "Play the video first, then add the timestamp.",
            });
            return;
          }

          void this.addNoteFromRange({
            useCurrentTime: true,
            selectorReferenceRouting: event.routing,
          });
        }
      });
      this.listenersSet = true;
    }

    if (!this.isCurrentYoutubeContent()) {
      this.removeInjectedUI();
      return;
    }

    this.missingElementReport.watch();
    await runBoundaryEffect(this.startVideoSessionEffect(generation));
  }

  private startVideoSessionEffect(generation: number): Effect.Effect<void> {
    return this.playerSettings.loadEffect(generation).pipe(
      Effect.map((isLoaded) => {
        if (!isLoaded || !this.isCurrentGeneration(generation)) {
          return;
        }

        this.observer.disconnect();
        if (this.isCurrentYoutubeContent()) {
          this.observer.start(generation);
        }
        this.checkMountPoints();

        this.session.startPlayerSearch(generation);
      }),
    );
  }

  private resetVideoSession() {
    this.session.reset();
    this.playerSettings.reset();
  }

  private isCurrentGeneration(generation: number) {
    return (
      !this.signal.aborted &&
      this.connected &&
      generation === this.initGeneration
    );
  }

  disconnectInjection = (): void => {
    if (!this.connected) return;
    this.connected = false;
    this.disconnectEvents?.();
    this.disconnectEvents = null;
    this.listenersSet = false;
    this.removeInjectedUI();
  };

  protected async onInitialize(): Promise<void> {
    const syncViewerIntegration = () => {
      const viewerIntegration = getCurrentViewerYoutubeInjectionIntegration();
      this.setState({ viewerIntegration });
    };
    this.registerCleanup(
      subscribeToViewerYoutubeInjectionIntegration(syncViewerIntegration),
    );
    syncViewerIntegration();
    this.connectInjection();
  }

  protected onInputsChange(previous: YouTubeInjectionLogicProps): void {
    const current = this.currentInputs;
    const sourceChanged = previous.viewerSourceUrl !== current.viewerSourceUrl;
    if (sourceChanged)
      this.setState({ isYoutubePage: this.page.isYoutubePage() });
    if (
      sourceChanged ||
      previous.viewerActionBarMountPoint !== current.viewerActionBarMountPoint
    ) {
      this.syncMountPoints();
    }
  }

  protected async onCleanup(): Promise<void> {
    this.disconnectInjection();
  }

  private hasEmbedVideoStarted() {
    return this.state.hasVideoStarted || this.session.hasCurrentVideoStarted();
  }

  private shouldBlockEmbedNoteUntilPlayback() {
    return this.page.isEmbedSurface() && !this.hasEmbedVideoStarted();
  }

  private isCurrentYoutubeContent() {
    return (
      isYoutubeVideoEntityType(this.page.getCurrentContentEntity()?.type) ||
      this.session.getPlayer() != null ||
      this.page.isYoutubePage() ||
      this.page.isTutorialPage() ||
      this.page.isLandingDemoPage() ||
      this.page.isViewerEmbedPage() ||
      this.page.getViewerIntegration() != null
    );
  }

  getVideoMetadata(): YoutubeVideoMetadata | undefined {
    return this.videoCache.getVideoMetadata();
  }

  private toolbarHidden = false;

  private checkMountPoints() {
    if (this.stopIfRuntimeContextInvalidated()) {
      return;
    }

    if (!this.isCurrentYoutubeContent()) {
      this.removeInjectedUI();
      return;
    }

    if (this.page.isMobile() && this.toolbarHidden) {
      this.mobileMount.cancelPending();
      this.mobileMount.restoreAppStyles();
      this.mobileMount.restoreBodyStyles();
      this.mobileMount.removeSpeedControlAnchor();
      for (const container of this.mainMount.getCandidates())
        container.remove();
      if (this.state.mountPoint) this.setState({ mountPoint: null });
      return;
    }
    if (!this.mobileMount.isPlayerLoaded()) {
      this.mobileMount.hideAppWhileWaitingForPlayer();
      return;
    }
    this.mobileMount.restoreAppStyles();

    if (
      !this.session.getPlayer() &&
      !this.page.isYoutubePage() &&
      !this.page.isTutorialPage() &&
      !this.page.isLandingDemoPage() &&
      !this.page.isViewerEmbedPage()
    ) {
      return;
    }
    this.checkMainMountPoint();
    if (this.page.isMobile()) {
      this.playerButton.remove();
    } else {
      this.mobileMount.removeSpeedControlAnchor();
      this.playerButton.check();
    }
  }

  private checkMainMountPoint() {
    const explicitViewerMountPoint = this.page.getViewerActionBarMountPoint();
    if (explicitViewerMountPoint || !this.page.isMobile()) {
      this.mobileMount.restoreBodyStyles();
    }
    if (explicitViewerMountPoint) {
      explicitViewerMountPoint.style.width = "100%";
      if (this.state.mountPoint !== explicitViewerMountPoint) {
        this.setState({ mountPoint: explicitViewerMountPoint });
      }
      return;
    }

    const existingContainer = this.mainMount.getExisting();

    if (this.page.isMobile()) {
      if (!this.mobileMount.isPlayerLoaded()) {
        this.mobileMount.hideAppWhileWaitingForPlayer();
        return;
      }
      this.mobileMount.checkMainMountPoint(
        existingContainer,
        this.initGeneration,
      );
      return;
    }

    this.mainMount.checkDesktop(existingContainer);
  }

  syncMountPoints = (toolbarHidden = this.toolbarHidden) => {
    this.toolbarHidden = toolbarHidden;
    this.checkMountPoints();
  };

  reportTimelineStorageError = (error: unknown) =>
    reportYoutubeError(this.core, {
      error,
      context: "youtube-slider-session",
      message: "Could not remember the timeline for this tab.",
    });

  captureMenuLoadError = (error: unknown) =>
    captureMenuLoadError(this.core, error);

  showMenuLoadError = () => showMenuLoadError(this.core);

  hideToolbar = () => {
    try {
      this.deps.youtubeToolbarSession.hideToolbar();
      this.setState({ toolbarHiddenForSession: true });
    } catch (error) {
      reportYoutubeError(this.core, {
        error,
        context: "youtube-toolbar-session-hide",
        message: "Could not hide the YouTube toolbar for this tab.",
      });
    }
  };

  disableToolbar = () => {
    const expectedUserId = this.deps.globalLogic.state.user?.id;
    return this.executeTask("disableToolbar", () =>
      Effect.tryPromise({
        try: () =>
          this.deps.bgModules.settings.disableYoutubeToolbar({
            expectedUserId,
          }),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() =>
            reportYoutubeError(this.core, {
              error,
              context: "youtube-toolbar-disable",
              message: "Could not disable the YouTube toolbar.",
            }),
          ),
        ),
        Effect.asVoid,
        Effect.uninterruptible,
      ),
    );
  };

  toggleInterface() {
    this.playerSettings.toggleInterface();
  }

  setPlaybackSpeed(speed: number) {
    this.playerSettings.setPlaybackSpeed(speed);
  }

  openTranscriptInSidebar = () =>
    openYoutubeTranscriptInSidebar({
      ...this.core,
      videoCache: this.videoCache,
    });

  createAnnotation = async (options?: { shiftKey?: boolean }) => {
    await this.addNoteFromRange(options);
  };

  takeSnapshot = async () => {
    await takeYoutubeSnapshot({
      ...this.core,
      page: this.page,
      videoCache: this.videoCache,
      getPlayer: () => this.session.getPlayer(),
    });
  };

  private getOpenVideoId = () =>
    extractYoutubeIdFromUrl(this.page.getSourceUrl());

  updateRange = (timelineSelection: number[]) => {
    this.rangeVideoId = this.getOpenVideoId();
    this.setState({ timelineSelection });
  };

  summarizeVideo = async (options?: SummarizeVideoOptions) => {
    await summarizeYoutubeVideo(
      { ...this.core, page: this.page, videoCache: this.videoCache },
      options,
    );
  };

  saveVideo = async () => {
    this.videoCache.saveVideo();
  };

  jumpToTime = (time: number) => this.session.jumpToTime(time);

  addNoteFromRange = async (options?: {
    shiftKey?: boolean;
    useCurrentTime?: boolean;
    selectorReferenceRouting?: "new-note" | "last-active-editor";
  }) => {
    await addYoutubeNoteFromRange(
      {
        ...this.core,
        page: this.page,
        videoCache: this.videoCache,
        shouldBlockEmbedNote: () => this.shouldBlockEmbedNoteUntilPlayback(),
        getPlayer: () => this.session.getPlayer(),
      },
      options,
    );
  };

  private removeInjectedUI() {
    this.initGeneration += 1;
    this.missingElementReport.cancel();
    this.mobileMount.restoreAppStyles();
    this.mobileMount.restoreBodyStyles();
    if (this.page.isMobile()) {
      this.mobileMount.cancelPending();
    }

    this.observer.disconnect();

    this.resetVideoSession();

    for (const mainContainer of this.mainMount.getCandidates()) {
      mainContainer.remove();
    }

    this.playerButton.remove();
    this.mobileMount.removeSpeedControlAnchor();

    this.setState({
      mountPoint: null,
      mobileSpeedControlAnchor: null,
      playerButtonMountPoint: null,
    });
  }
}
