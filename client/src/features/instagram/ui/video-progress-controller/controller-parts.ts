import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import { CONTROLLER_HEIGHT_PX } from "./controller-placement";
import { CONTROLLER_STYLES } from "./controller-styles";
import { MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE } from "./video-values";

const CONTROLLER_ATTRIBUTE = "data-memex-instagram-video-progress-controller";
const HOST_ATTRIBUTE = "data-memex-instagram-video-host";
const PLAYBACK_RATE_STEP = 0.25;

export interface ControllerIcons {
  memex: string;
  speakerOff: string;
  speakerOn: string;
}

/**
 * Read once: a page outlives an update of the extension, after which its
 * runtime gives no address any more.
 */
export function readControllerIcons(): ControllerIcons {
  const getUrl = (path: string) =>
    globalThis.chrome?.runtime?.getURL?.(path) ?? path;
  return {
    memex: getUrl(ICON_EXT_PATH_REGISTRY.memexIconOnly ?? ""),
    speakerOff: getUrl("/public/files/icons/speakerOff.svg"),
    speakerOn: getUrl("/public/files/icons/speakerOn.svg"),
  };
}

/** Those of a script from before an update, which nobody answers any more. */
export function removeLeftControllers(): void {
  for (const host of document.querySelectorAll(`[${HOST_ATTRIBUTE}]`)) {
    host.remove();
  }
}

const createElement = <Name extends "div" | "span" | "img">(
  name: Name,
  className: string,
): HTMLElementTagNameMap[Name] => {
  const element = document.createElement(name);
  element.className = className;
  return element;
};

const createButton = (className: string, label?: string): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  if (label) button.setAttribute("aria-label", label);
  return button;
};

const createRange = (
  className: string,
  label: string,
  limits: { min: number; max?: number; step: number },
): HTMLInputElement => {
  const input = document.createElement("input");
  input.type = "range";
  input.className = className;
  input.min = String(limits.min);
  if (limits.max !== undefined) input.max = String(limits.max);
  input.step = String(limits.step);
  input.setAttribute("aria-label", label);
  return input;
};

const createPanel = (className: string): HTMLDivElement => {
  const panel = createElement("div", className);
  panel.style.display = "none";
  return panel;
};

/** The elements of one controller, in a shadow root of their own. */
export function createControllerParts(icons: ControllerIcons) {
  const root = createElement("div", "controller");
  root.setAttribute(CONTROLLER_ATTRIBUTE, "true");
  root.style.display = "none";
  root.style.left = "0px";
  root.style.top = "0px";
  root.style.height = `${CONTROLLER_HEIGHT_PX}px`;

  const memexMark = createButton("mark", "Open Memex dashboard");
  const memexIcon = createElement("img", "mark-icon");
  memexIcon.src = icons.memex;
  memexIcon.alt = "";
  memexIcon.draggable = false;
  memexMark.append(memexIcon);

  const rangeInput = createRange("position", "Video position", {
    min: 0,
    step: 0.01,
  });
  const timeLabel = createElement("span", "time");

  const speedControl = createElement("div", "setting");
  const speedButton = createButton("speed-button");
  const speedPanel = createPanel("speed-panel");
  const speedInput = createRange("speed-input", "Playback speed", {
    min: MIN_PLAYBACK_RATE,
    max: MAX_PLAYBACK_RATE,
    step: PLAYBACK_RATE_STEP,
  });
  const speedLabel = createElement("span", "speed-label");
  speedPanel.append(speedInput, speedLabel);
  speedControl.append(speedButton, speedPanel);

  const volumeControl = createElement("div", "setting");
  const volumeButton = createButton("volume-button", "Video volume");
  const volumeIcon = createElement("span", "volume-icon");
  volumeIcon.setAttribute("aria-hidden", "true");
  volumeButton.append(volumeIcon);
  const volumePanel = createPanel("volume-panel");
  const volumeInput = createRange("volume-input", "Video volume", {
    min: 0,
    max: 1,
    step: 0.01,
  });
  const muteButton = createButton("mute-button");
  volumePanel.append(volumeInput, muteButton);
  volumeControl.append(volumeButton, volumePanel);

  root.append(memexMark, rangeInput, timeLabel, speedControl, volumeControl);
  const shadowHost = document.createElement("div");
  shadowHost.setAttribute(HOST_ATTRIBUTE, "true");
  shadowHost.style.display = "contents";
  const style = document.createElement("style");
  style.textContent = CONTROLLER_STYLES;
  shadowHost.attachShadow({ mode: "open" }).append(root, style);

  return {
    shadowHost,
    root,
    memexMark,
    rangeInput,
    timeLabel,
    speedControl,
    speedButton,
    speedPanel,
    speedInput,
    speedLabel,
    volumeControl,
    volumeButton,
    volumeIcon,
    volumePanel,
    volumeInput,
    muteButton,
  };
}

export type ControllerParts = ReturnType<typeof createControllerParts>;
