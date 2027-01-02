export const VIDEO_OVERLAY_SIZE_PX = 32;
export const VIDEO_OVERLAY_CLASS = "memex-video-overlay";

const BUTTON_LABEL = "Memex video actions";

/**
 * The look of `OverlayButton size="icon"` with the values of the light theme:
 * the theme of Memex never reached this shadow root, so the button is the same
 * on a dark page. `OverlayButton` needs React and the theme in each tab.
 */
const BUTTON_STYLES = `
button {
  --ring: 0 0 #0000, 0 0 #0000;
  --shadow: 0 1px 2px 0 rgb(0 0 0 / 5%);
  position: relative;
  box-sizing: border-box;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: ${VIDEO_OVERLAY_SIZE_PX}px;
  height: ${VIDEO_OVERLAY_SIZE_PX}px;
  margin: 0;
  padding: 0;
  border: 1px solid rgb(0 0 0 / 10%);
  border-radius: 10px;
  background: #fff padding-box;
  box-shadow: var(--ring), var(--shadow);
  cursor: pointer;
  outline: none;
  transition: box-shadow 150ms cubic-bezier(0.4, 0, 0.2, 1);
}
button::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 9px;
  pointer-events: none;
}
button:not(:active)::before {
  box-shadow: 0 1px rgb(0 0 0 / 4%);
}
@media (hover: hover) {
  button:hover {
    --shadow: 0 4px 6px -1px rgb(0 0 0 / 10%), 0 2px 4px -2px rgb(0 0 0 / 10%);
    border-color: oklch(70.8% 0 0);
  }
}
button:focus-visible {
  --ring: 0 0 0 1px #fff, 0 0 0 3px oklch(70.8% 0 0);
}
button:active {
  --shadow: 0 0 #0000;
  border-color: oklch(70.8% 0 0);
}
@media (pointer: coarse) {
  button::after {
    content: "";
    position: absolute;
    box-sizing: border-box;
    width: 100%;
    min-width: 44px;
    height: 100%;
    min-height: 44px;
  }
}
img {
  display: block;
  width: 18px;
  height: 18px;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
}
`;

/** The still hidden Memex button of a video. */
export function createVideoOverlay(
  document: Document,
  iconUrl: string,
): {
  overlay: HTMLElement;
  button: HTMLButtonElement;
} {
  const overlay = document.createElement("div");
  overlay.className = VIDEO_OVERLAY_CLASS;
  // `all: initial` and the shadow root below keep the host site's CSS
  // from resizing or shifting the button and its icon.
  overlay.style.cssText = `
            all: initial;
            box-sizing: border-box;
            position: fixed;
            top: 0;
            left: 0;
            width: ${VIDEO_OVERLAY_SIZE_PX}px;
            height: ${VIDEO_OVERLAY_SIZE_PX}px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 2147483647;
        `;

  const style = document.createElement("style");
  style.textContent = BUTTON_STYLES;
  const button = document.createElement("button");
  button.type = "button";
  button.title = BUTTON_LABEL;
  button.setAttribute("aria-label", BUTTON_LABEL);
  const icon = document.createElement("img");
  icon.alt = "";
  icon.src = iconUrl;
  button.append(icon);
  overlay
    .attachShadow({ mode: "open", delegatesFocus: true })
    .append(style, button);
  // The site uses keys such as Space for its own player.
  overlay.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  setVideoOverlayShown(overlay, false);
  return { overlay, button };
}

/**
 * Shows or hides the button. A hidden one is only transparent, because the
 * keyboard cannot reach an element without a box.
 */
export function setVideoOverlayShown(overlay: HTMLElement, shown: boolean) {
  overlay.style.opacity = shown ? "1" : "0";
  overlay.style.pointerEvents = shown ? "auto" : "none";
}

export function isVideoOverlayShown(overlay: HTMLElement): boolean {
  return overlay.style.opacity !== "0";
}
