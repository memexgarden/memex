import { resolveVideoOverlayHost } from "./video-overlay-host";
import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  clamp,
  formatPlaybackRate,
  formatTime,
  getFiniteDuration,
  getPlaybackRate,
  getVolume,
} from "./video-values";
import { retainPositionedHost, type PositionedHosts } from "./positioned-host";
import {
  fitsController,
  getControllerPlacement,
  isInWindow,
  rectContainsPoint,
  setControllerVisible,
} from "./controller-placement";
import { followControllerKeyboard } from "./controller-keyboard";
import {
  createControllerParts,
  type ControllerIcons,
  type ControllerParts,
} from "./controller-parts";

const FLYOUT_CLOSE_DELAY_MS = 500;

export class VideoProgressController {
  private readonly parts: ControllerParts;
  private readonly host: HTMLElement;
  private readonly releasePositionedHost: () => void;
  private readonly removal = new AbortController();
  private isSeeking = false;
  private isHovered = false;
  private hasKeyboardFocus = false;
  private isShown = false;
  private readonly stopFollowingKeyboard: () => void;
  private speedPanelCloseTimeout: number | null = null;
  private volumePanelCloseTimeout: number | null = null;

  private readonly stopInstagramInteraction = (event: Event) => {
    event.stopPropagation();
  };

  private readonly preventInstagramDrag = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  private readonly handleRangeInput = (event: Event) => {
    event.stopPropagation();

    const duration = getFiniteDuration(this.video);
    if (duration == null) {
      return;
    }

    this.isSeeking = true;
    const nextTime = clamp(Number(this.parts.rangeInput.value), 0, duration);
    this.video.currentTime = nextTime;
    this.updateDisplay();
  };

  private readonly handleSeekStart = (event: Event) => {
    event.stopPropagation();
    this.isSeeking = true;
  };

  private readonly handleSeekEnd = () => {
    this.isSeeking = false;
    this.updateDisplay();
  };

  private readonly showSpeedPanel = () => {
    this.hideVolumePanel();
    this.cancelSpeedPanelClose();
    this.parts.speedPanel.style.display = "flex";
  };

  private readonly scheduleSpeedPanelClose = () => {
    this.cancelSpeedPanelClose();
    this.speedPanelCloseTimeout = window.setTimeout(() => {
      this.hideSpeedPanel();
    }, FLYOUT_CLOSE_DELAY_MS);
  };

  private readonly hideSpeedPanel = () => {
    this.cancelSpeedPanelClose();
    this.parts.speedPanel.style.display = "none";
  };

  private readonly showVolumePanel = () => {
    this.hideSpeedPanel();
    this.cancelVolumePanelClose();
    this.parts.volumePanel.style.display = "flex";
  };

  private readonly scheduleVolumePanelClose = () => {
    this.cancelVolumePanelClose();
    this.volumePanelCloseTimeout = window.setTimeout(() => {
      this.hideVolumePanel();
    }, FLYOUT_CLOSE_DELAY_MS);
  };

  private readonly hideVolumePanel = () => {
    this.cancelVolumePanelClose();
    this.parts.volumePanel.style.display = "none";
  };

  private readonly handleKeyboardFocus = (part: HTMLElement | null) => {
    const hadKeyboardFocus = this.hasKeyboardFocus;
    this.hasKeyboardFocus = part != null;
    this.updatePosition();
    if (this.parts.speedControl.contains(part)) {
      this.showSpeedPanel();
    } else if (this.parts.volumeControl.contains(part)) {
      this.showVolumePanel();
    } else if (part || hadKeyboardFocus) {
      this.hideSpeedPanel();
      this.hideVolumePanel();
    }
  };

  private readonly handleSpeedInput = (event: Event) => {
    event.stopPropagation();

    const playbackRate = clamp(
      Number(this.parts.speedInput.value),
      MIN_PLAYBACK_RATE,
      MAX_PLAYBACK_RATE,
    );
    this.video.playbackRate = playbackRate;
    this.updateSpeedDisplay(playbackRate);
  };

  private readonly handleVolumeInput = (event: Event) => {
    event.stopPropagation();

    const volume = clamp(Number(this.parts.volumeInput.value), 0, 1);
    this.video.volume = volume;
    this.updateVolumeDisplay();
  };

  private readonly handleMuteToggle = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();

    this.deps.onMutedPreferenceChange(!this.video.muted);
  };

  private readonly handleOpenDashboard = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();

    window.open(this.deps.dashboardUrl, "_blank", "noopener,noreferrer");
  };

  private readonly handleVideoVolumeChange = () => {
    if (this.enforceMutedPreference()) {
      return;
    }

    this.updateDisplay();
  };

  private readonly updateDisplay = () => {
    this.enforceMutedPreference();

    const duration = getFiniteDuration(this.video);
    const currentTime = Number.isFinite(this.video.currentTime)
      ? this.video.currentTime
      : 0;

    this.parts.rangeInput.disabled = duration == null;
    this.parts.rangeInput.max = duration == null ? "0" : String(duration);

    if (!this.isSeeking) {
      this.parts.rangeInput.value =
        duration == null ? "0" : String(clamp(currentTime, 0, duration));
    }

    this.parts.timeLabel.textContent =
      duration == null
        ? formatTime(currentTime)
        : `${formatTime(currentTime)} / ${formatTime(duration)}`;

    this.updateSpeedDisplay(getPlaybackRate(this.video));
    this.updateVolumeDisplay();
    this.updatePosition();
  };

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly deps: {
      getMutedPreference(): boolean | null;
      onMutedPreferenceChange(muted: boolean): void;
      dashboardUrl: string;
      icons: ControllerIcons;
      positionedHosts: PositionedHosts;
    },
  ) {
    this.host = resolveVideoOverlayHost(video);
    this.releasePositionedHost = retainPositionedHost(
      this.deps.positionedHosts,
      this.host,
    );
    this.parts = createControllerParts(this.deps.icons);
    this.setShown(false);
    this.host.appendChild(this.parts.shadowHost);

    const mutedPreference = this.deps.getMutedPreference();
    if (mutedPreference != null) {
      this.applyMutedPreference(mutedPreference);
    }

    this.stopFollowingKeyboard = followControllerKeyboard({
      root: this.parts.root,
      rangeInput: this.parts.rangeInput,
      video: this.video,
      onFocus: this.handleKeyboardFocus,
      onSeek: this.updateDisplay,
    });
    this.followParts();
    this.followVideo();
    this.updateDisplay();
  }

  private followParts() {
    const { parts } = this;
    const { signal } = this.removal;
    const follow = (
      element: HTMLElement,
      listeners: Record<string, (event: never) => void>,
    ) => {
      for (const [type, listener] of Object.entries(listeners)) {
        element.addEventListener(type, listener as EventListener, { signal });
      }
    };
    follow(parts.root, {
      click: this.stopInstagramInteraction,
      dblclick: this.stopInstagramInteraction,
      pointerdown: this.stopInstagramInteraction,
      dragstart: this.preventInstagramDrag,
    });
    follow(parts.memexMark, { click: this.handleOpenDashboard });
    follow(parts.rangeInput, {
      pointerdown: this.handleSeekStart,
      input: this.handleRangeInput,
      change: this.handleSeekEnd,
    });
    follow(parts.speedButton, {
      mouseenter: this.showSpeedPanel,
      mouseleave: this.scheduleSpeedPanelClose,
    });
    follow(parts.speedPanel, {
      mouseenter: this.showSpeedPanel,
      mouseleave: this.hideSpeedPanel,
    });
    follow(parts.speedInput, {
      pointerdown: this.handleSeekStart,
      input: this.handleSpeedInput,
    });
    follow(parts.volumeButton, {
      mouseenter: this.showVolumePanel,
      mouseleave: this.scheduleVolumePanelClose,
      click: this.handleMuteToggle,
    });
    follow(parts.volumePanel, {
      mouseenter: this.showVolumePanel,
      mouseleave: this.hideVolumePanel,
    });
    follow(parts.volumeInput, {
      pointerdown: this.handleSeekStart,
      input: this.handleVolumeInput,
    });
    follow(parts.muteButton, { click: this.handleMuteToggle });
    window.addEventListener("pointerup", this.handleSeekEnd, {
      capture: true,
      signal,
    });
  }

  private followVideo() {
    const { signal } = this.removal;
    for (const type of [
      "loadedmetadata",
      "durationchange",
      "timeupdate",
      "emptied",
      "ratechange",
    ]) {
      this.video.addEventListener(type, this.updateDisplay, { signal });
    }
    this.video.addEventListener("volumechange", this.handleVideoVolumeChange, {
      signal,
    });
  }

  applyMutedPreference(muted: boolean) {
    this.video.muted = muted;
    this.updateVolumeDisplay();
  }

  setHovered(isHovered: boolean) {
    this.isHovered = isHovered;
    this.updatePosition();
  }

  updateHover(clientX: number, clientY: number) {
    const videoRect = this.video.getBoundingClientRect();
    const rootRect = this.parts.root.getBoundingClientRect();
    const isOverController =
      this.isShown && rectContainsPoint(rootRect, clientX, clientY);

    this.setHovered(
      rectContainsPoint(videoRect, clientX, clientY) || isOverController,
    );
  }

  updatePosition() {
    const videoRect = this.video.getBoundingClientRect();
    const fits = fitsController(videoRect);
    this.parts.root.style.display = fits ? "flex" : "none";
    // The browser scrolls to a video that gets the focus outside the window.
    this.setShown(
      fits &&
        (this.hasKeyboardFocus || (this.isHovered && isInWindow(videoRect))),
    );
    if (!this.isShown) {
      this.hideSpeedPanel();
      this.hideVolumePanel();
      return;
    }

    const hostRect = this.host.getBoundingClientRect();
    const { left, top, width } = getControllerPlacement(videoRect, hostRect);

    this.parts.root.style.left = `${left}px`;
    this.parts.root.style.top = `${top}px`;
    this.parts.root.style.width = `${width}px`;
  }

  private setShown(isShown: boolean) {
    this.isShown = isShown;
    setControllerVisible(this.parts.root, isShown);
  }

  dispose() {
    this.cancelSpeedPanelClose();
    this.cancelVolumePanelClose();
    this.removal.abort();
    this.stopFollowingKeyboard();
    this.parts.shadowHost.remove();
    this.releasePositionedHost();
  }

  private updateSpeedDisplay(playbackRate: number) {
    const formattedRate = formatPlaybackRate(playbackRate);

    this.parts.speedButton.textContent = `${formattedRate}x`;
    this.parts.speedButton.setAttribute(
      "aria-label",
      `Playback speed ${formattedRate}x`,
    );
    this.parts.speedInput.value = String(playbackRate);
    this.parts.speedLabel.textContent = `${formattedRate}x`;
  }

  private updateVolumeDisplay() {
    const volume = getVolume(this.video);
    const isMuted = this.video.muted;

    this.parts.volumeInput.value = String(volume);
    const { speakerOff, speakerOn } = this.deps.icons;
    const speakerIconUrl = isMuted ? speakerOff : speakerOn;
    this.parts.volumeIcon.style.maskImage = `url("${speakerIconUrl}")`;
    this.parts.volumeIcon.style.webkitMaskImage = `url("${speakerIconUrl}")`;
    this.parts.volumeButton.setAttribute(
      "aria-label",
      isMuted ? "Video muted" : `Video volume ${Math.round(volume * 100)}%`,
    );
    this.parts.muteButton.textContent = isMuted ? "Unmute" : "Mute";
    this.parts.muteButton.setAttribute(
      "aria-label",
      isMuted
        ? "Always unmute Instagram videos"
        : "Always mute Instagram videos",
    );
  }

  private enforceMutedPreference(): boolean {
    const mutedPreference = this.deps.getMutedPreference();
    if (mutedPreference == null || this.video.muted === mutedPreference) {
      return false;
    }

    this.video.muted = mutedPreference;
    this.updateVolumeDisplay();
    return true;
  }

  private cancelSpeedPanelClose() {
    if (this.speedPanelCloseTimeout == null) {
      return;
    }

    window.clearTimeout(this.speedPanelCloseTimeout);
    this.speedPanelCloseTimeout = null;
  }

  private cancelVolumePanelClose() {
    if (this.volumePanelCloseTimeout == null) {
      return;
    }

    window.clearTimeout(this.volumePanelCloseTimeout);
    this.volumePanelCloseTimeout = null;
  }
}
