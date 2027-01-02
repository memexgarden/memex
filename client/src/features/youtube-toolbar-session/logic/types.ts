export type YoutubeSessionFlag = "toolbar-hidden" | "slider-pinned";

export interface YoutubeToolbarSessionBackgroundRemoteInterface {
  isToolbarHidden(): boolean;
  hideToolbar(): void;
  isTimelinePinned(): boolean;
  pinTimeline(): void;
}
