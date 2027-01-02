import type { SiteButtons } from "@/features/core/live/site-buttons/types";
import { InstagramVideoProgressControllerManager } from "./video-progress-controller/video-progress-controller-manager";

/** The person muted the videos of Instagram, or unmuted them. */
export interface InstagramMutedRequest {
  muted: boolean;
}

/**
 * Asks for the stored choice, which is null when there is none. The background
 * owns its key and its format.
 */
export type ReadMutedPreference = (
  onRead: (muted: boolean | null) => void,
) => void;

/**
 * The progress bar, volume and speed of each video, which work on the page
 * alone. Only a new mute choice goes to the app, which stores it.
 */
export function createInstagramVideoButtons(
  readMuted: ReadMutedPreference,
): SiteButtons<InstagramMutedRequest> {
  return {
    id: "instagramVideo",
    mount({ host, memexOrigin, signal }) {
      const manager = new InstagramVideoProgressControllerManager({
        readMuted,
        onMutedChange: (muted) => host.use({ muted }),
        dashboardUrl: `${memexOrigin}/dashboard`,
      });
      manager.start();
      signal.addEventListener("abort", () => manager.dispose(), { once: true });
    },
  };
}
