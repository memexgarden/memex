import type { SiteButtons } from "@/features/core/live/site-buttons/types";
import {
  createInstagramVideoButtons,
  type InstagramMutedRequest,
  type ReadMutedPreference,
} from "./instagram-video-buttons";
import { addHostPageFont } from "@/features/core/utils/host-page-font";

/** The controls of the videos in a tab that has no app yet. */
export function createInstagramStandingVideoButtons(
  readMuted: ReadMutedPreference,
): SiteButtons<InstagramMutedRequest> {
  const videoButtons = createInstagramVideoButtons(readMuted);
  return {
    id: videoButtons.id,
    mount(page) {
      addHostPageFont(page.document, page.signal);
      videoButtons.mount(page);
    },
  };
}
