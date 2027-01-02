import type { SitePressListener } from "./types";

/** Dims a button without its own busy look while its press waits for the app. */
export function showPressWait(button: HTMLElement): SitePressListener {
  return (state) => {
    if (state === "running") {
      button.setAttribute("aria-busy", "true");
      button.style.opacity = "0.5";
    } else {
      button.removeAttribute("aria-busy");
      button.style.opacity = "";
    }
  };
}
