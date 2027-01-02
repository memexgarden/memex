import { HOST_PAGE_FONT_FAMILY } from "@/features/core/utils/host-page-font";

const FOREGROUND = "oklch(26.9% 0 0)";
const MUTED_FOREGROUND = "color-mix(in srgb, oklch(55.6% 0 0) 90%, black)";
const BORDER = "1px solid color-mix(in oklab, black 8%, transparent)";
const FOCUS_RING = "color-mix(in oklab, oklch(70.8% 0 0) 50%, transparent)";

/**
 * The values of the light theme, which the controls have on each page: nothing
 * gives them the dark one. The theme itself would be too much for an idle tab.
 */
export const CONTROLLER_STYLES = `
:host {
  all: initial; font-size: inherit; line-height: 1.5; color: ${FOREGROUND};
  font-family: "${HOST_PAGE_FONT_FAMILY}", "Cal Sans", sans-serif;
  -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;
}
* {
  box-sizing: border-box; margin: 0; padding: 0; border: 0 solid;
  outline-color: ${FOCUS_RING};
}
button, input {
  font: inherit; letter-spacing: inherit; color: inherit;
  border-radius: 0; background-color: transparent; opacity: 1; cursor: pointer;
}
button { appearance: button; }
input { accent-color: ${FOREGROUND}; }
.controller {
  position: absolute; z-index: 2147483647;
  display: flex; align-items: center; gap: 8px;
  padding: 6px 10px; border: ${BORDER}; background-color: white;
}
.mark {
  display: flex; flex: none; align-items: center; justify-content: center;
  width: 24px; height: 24px; -webkit-user-select: none; user-select: none;
}
.mark-icon {
  display: block; width: 16px; height: 16px; max-width: 100%;
  pointer-events: none;
}
.position { flex: auto; min-width: 0; height: 20px; }
.time {
  flex: none; min-width: 72px; text-align: right; white-space: nowrap;
  color: ${MUTED_FOREGROUND}; -webkit-user-select: none; user-select: none;
}
.setting { position: relative; display: flex; flex: none; align-items: center; }
.speed-button, .volume-button {
  display: inline-flex; align-items: center; justify-content: center;
  height: 24px;
}
.speed-button { padding: 0 4px; }
.volume-button { width: 24px; }
.volume-icon {
  display: block; width: 16px; height: 16px; pointer-events: none;
  background-color: ${FOREGROUND};
  -webkit-mask-position: center; mask-position: center;
  -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat;
  -webkit-mask-size: contain; mask-size: contain;
}
.speed-panel, .volume-panel {
  position: absolute; right: 0; bottom: 32px;
  display: flex; flex-direction: column; gap: 8px;
  padding: 10px; border: ${BORDER}; background-color: white;
}
.speed-panel { width: 160px; }
.speed-input { width: 100%; }
.speed-label {
  text-align: center; color: ${MUTED_FOREGROUND}; -webkit-user-select: none; user-select: none;
}
.volume-panel { width: 72px; }
.volume-input {
  align-self: center; width: 24px; height: 112px;
  writing-mode: vertical-lr; direction: rtl;
}
.mute-button {
  width: 100%; height: 24px; padding: 0 6px;
  border: ${BORDER}; background-color: white;
}
`;
