import type { YoutubeToolbarSessionBackgroundRemoteInterface } from "@/features/youtube-toolbar-session/logic/types";
import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ViewerYoutubeToolMode } from "@/features/content-viewer/types";
import {
  lazyToolbarMenuPopup,
  loadToolbarMenuPopup,
  PlaybackSpeedSlider,
  VideoRangeSelector,
  type LoadedToolbarMenuPopup,
} from "./youtube-lazy-parts";

export interface YouTubeInjectionViewInputs {
  isOnYoutubePage: boolean;
  onTimelineStorageError(error: unknown): void;
  captureMenuLoadError(error: unknown): void;
  showMenuLoadError(): void;
  isMemexUIReady: boolean;
  isMobileInjection: boolean;
  /** The layout has no closed timeline. */
  isTimelineAlwaysShown: boolean;
  initialToolMode?: ViewerYoutubeToolMode;
  toolbarHidden?: boolean;
  syncMountPoints(toolbarHidden?: boolean): void;
  openTranscriptInSidebar(): void;
  summarizeVideo(): Promise<void>;
}

type YouTubeInjectionViewDeps = {
  /** Recreate the action bar when the owning injection is replaced. */
  injectionIdentity: symbol;
  youtubeToolbarSession: YoutubeToolbarSessionBackgroundRemoteInterface;
  initialInputs: YouTubeInjectionViewInputs;
};

/**
 * Owns the injected action bar's measured layout and the work that waits for
 * the Memex UI to be ready: the initial tool mode and the mount point check.
 */
export class YouTubeInjectionViewLogic extends Logic<
  YouTubeInjectionViewDeps,
  {
    actionBarZoom: number;
    mobileShellHeight: number | null;
    timelineOpen: boolean;
    /** The tab remembers that the person used the timeline. */
    isTimelinePinned: boolean;
    /** True also after a failed load, which the part shows itself. */
    isTimelineLoadDone: boolean;
    isSpeedSliderLoadDone: boolean;
    toolbarMenuAnchor: HTMLButtonElement | null;
    ToolbarMenuPopup: LoadedToolbarMenuPopup | null;
    speedControlsPinned: boolean;
  }
> {
  readonly containerRef = { current: null as HTMLDivElement | null };
  readonly actionBarFrameRef = { current: null as HTMLDivElement | null };
  readonly actionBarRef = { current: null as HTMLDivElement | null };
  private didApplyInitialToolMode = false;
  private timelineHovered = false;
  private timelineFocused = false;
  private timelineHideTimer?: ReturnType<typeof setTimeout>;

  constructor(deps: YouTubeInjectionViewDeps) {
    super({
      deps,
      initialState: {
        actionBarZoom: 1,
        mobileShellHeight: null,
        timelineOpen: false,
        isTimelinePinned: false,
        isTimelineLoadDone: false,
        isSpeedSliderLoadDone: false,
        toolbarMenuAnchor: null,
        ToolbarMenuPopup:
          lazyToolbarMenuPopup.getLoaded()?.YoutubeToolbarMenuPopup ?? null,
        speedControlsPinned: false,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.restoreTimeline();
    this.loadShownParts();
    this.applyInitialToolModeWhenReady();
    this.currentInputs.syncMountPoints(this.currentInputs.toolbarHidden);
  }

  protected onInputsChange(previous: YouTubeInjectionViewInputs): void {
    const current = this.currentInputs;
    if (
      previous.isMemexUIReady !== current.isMemexUIReady ||
      previous.isOnYoutubePage !== current.isOnYoutubePage ||
      previous.isMobileInjection !== current.isMobileInjection
    ) {
      this.restoreTimeline();
    }
    if (
      previous.isTimelineAlwaysShown !== current.isTimelineAlwaysShown ||
      previous.isMobileInjection !== current.isMobileInjection ||
      previous.toolbarHidden !== current.toolbarHidden
    ) {
      this.loadShownParts();
    }
    if (
      previous.isMemexUIReady !== current.isMemexUIReady ||
      previous.initialToolMode !== current.initialToolMode
    ) {
      this.applyInitialToolModeWhenReady();
    }
    if (
      previous.isMemexUIReady !== current.isMemexUIReady ||
      previous.toolbarHidden !== current.toolbarHidden
    ) {
      this.currentInputs.syncMountPoints(this.currentInputs.toolbarHidden);
    }
    if (
      previous.isMobileInjection !== current.isMobileInjection &&
      !current.isMobileInjection
    ) {
      this.setState({ actionBarZoom: 1, mobileShellHeight: null });
    }
  }

  private applyInitialToolModeWhenReady(): void {
    const { initialToolMode, isMemexUIReady } = this.currentInputs;
    if (this.didApplyInitialToolMode || !initialToolMode || !isMemexUIReady) {
      return;
    }

    this.didApplyInitialToolMode = true;
    if (initialToolMode === "transcript") {
      this.currentInputs.openTranscriptInSidebar();
    } else if (initialToolMode === "summary") {
      void this.currentInputs.summarizeVideo();
    }
  }

  setActionBarZoom = (actionBarZoom: number) =>
    this.setState({ actionBarZoom });
  setMobileShellHeight = (mobileShellHeight: number | null) =>
    this.setState({ mobileShellHeight });

  /** The bar waits for the parts that it shows from the start, so it never grows. */
  private loadShownParts() {
    const { isMobileInjection, isTimelineAlwaysShown, toolbarHidden } =
      this.currentInputs;
    if (toolbarHidden) return;
    if (isTimelineAlwaysShown || this.state.timelineOpen) this.loadTimeline();
    if (isMobileInjection && !this.state.isSpeedSliderLoadDone) {
      void runBoundaryEffect(
        Effect.promise(PlaybackSpeedSlider.preload).pipe(
          Effect.map(() => this.setState({ isSpeedSliderLoadDone: true })),
        ),
      );
    }
  }

  private loadTimeline() {
    if (this.state.isTimelineLoadDone) return;
    void runBoundaryEffect(
      Effect.promise(VideoRangeSelector.preload).pipe(
        Effect.map(() => this.setState({ isTimelineLoadDone: true })),
      ),
    );
  }

  /** The menu opens on this press, or when its code comes. */
  openToolbarMenu = (toolbarMenuAnchor: HTMLButtonElement) => {
    this.setState({ toolbarMenuAnchor });
    this.preloadToolbarMenu();
  };

  preloadToolbarMenu = () => {
    if (this.state.ToolbarMenuPopup) return;
    const { isMobileInjection, captureMenuLoadError, showMenuLoadError } =
      this.currentInputs;
    const { signal } = this;
    void runBoundaryEffect(
      loadToolbarMenuPopup({
        isSheet: isMobileInjection,
        onError: captureMenuLoadError,
      }).pipe(
        Effect.map((ToolbarMenuPopup) => {
          if (signal.aborted) return;
          if (ToolbarMenuPopup) {
            this.setState({ ToolbarMenuPopup });
          } else if (this.state.toolbarMenuAnchor) {
            this.closeToolbarMenu();
            showMenuLoadError();
          }
        }),
      ),
    );
  };

  closeToolbarMenu = () => this.setState({ toolbarMenuAnchor: null });

  private restoreTimeline() {
    const { isMemexUIReady, isOnYoutubePage, isMobileInjection } =
      this.currentInputs;
    if (
      !isMemexUIReady ||
      !isOnYoutubePage ||
      isMobileInjection ||
      this.state.isTimelinePinned
    )
      return;
    try {
      if (this.deps.youtubeToolbarSession.isTimelinePinned()) {
        this.setState({ isTimelinePinned: true });
        this.updateTimelineVisibility();
      }
    } catch (error) {
      this.currentInputs.onTimelineStorageError(error);
    }
  }

  pinTimeline = () => {
    if (
      this.state.isTimelinePinned ||
      this.currentInputs.isMobileInjection ||
      !this.currentInputs.isOnYoutubePage
    )
      return;
    this.setState({ isTimelinePinned: true });
    this.updateTimelineVisibility();
    try {
      this.deps.youtubeToolbarSession.pinTimeline();
    } catch (error) {
      this.currentInputs.onTimelineStorageError(error);
    }
  };

  private updateTimelineVisibility() {
    clearTimeout(this.timelineHideTimer);
    if (
      this.state.isTimelinePinned ||
      this.timelineHovered ||
      this.timelineFocused
    ) {
      this.setState({ timelineOpen: true });
      this.loadTimeline();
    } else {
      this.timelineHideTimer = setTimeout(
        () => this.setState({ timelineOpen: false }),
        350,
      );
    }
  }

  setTimelineHovered = (hovered: boolean) => {
    if (this.currentInputs.isMobileInjection) return;
    this.timelineHovered = hovered;
    this.updateTimelineVisibility();
  };

  handleTimelineFocus = (event: { target: HTMLElement }) => {
    if (
      this.currentInputs.isMobileInjection ||
      !event.target.matches(":focus-visible")
    )
      return;
    this.timelineFocused = true;
    this.updateTimelineVisibility();
  };

  handleTimelineBlur = (event: {
    currentTarget: HTMLElement;
    relatedTarget: Node | null;
  }) => {
    if (
      !this.timelineFocused ||
      event.currentTarget.contains(event.relatedTarget)
    )
      return;
    this.timelineFocused = false;
    this.updateTimelineVisibility();
  };

  toggleSpeedControls = () =>
    this.setState({ speedControlsPinned: !this.state.speedControlsPinned });

  protected async onCleanup(): Promise<void> {
    clearTimeout(this.timelineHideTimer);
  }
}
