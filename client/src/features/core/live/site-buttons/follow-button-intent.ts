import { createPreloadIntent } from "../ui/sidebar-preload-intent";
import type { SiteButtonsHost } from "./types";

/**
 * Loads the app when the pointer rests on a button that needs it, or at once
 * when the person presses it or moves the focus to it.
 */
export function followButtonIntent(
  button: HTMLElement,
  host: Pick<SiteButtonsHost<never>, "prepare">,
  signal: AbortSignal,
): void {
  const { cancel, request, waitForRest } = createPreloadIntent(() => {
    if (!signal.aborted) host.prepare();
  });
  button.addEventListener("pointerenter", waitForRest, { signal });
  button.addEventListener("pointerleave", cancel, { signal });
  button.addEventListener("pointerdown", request, { signal });
  button.addEventListener("focusin", request, { signal });
}
