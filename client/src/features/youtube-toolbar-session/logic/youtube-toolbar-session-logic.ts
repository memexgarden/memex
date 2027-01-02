import { Logic } from "@app/common/features/core/logic/logic";
import type { YoutubeToolbarSessionStorage } from "../storage/youtube-toolbar-session-storage";
import type { YoutubeToolbarSessionBackgroundRemoteInterface } from "./types";

type YoutubeToolbarSessionDeps = { storage: YoutubeToolbarSessionStorage };

// This part of the background API runs in the document because the extension
// worker cannot access the current tab's session storage.
export class YoutubeToolbarSessionLogic
  extends Logic<YoutubeToolbarSessionDeps, Record<string, never>>
  implements YoutubeToolbarSessionBackgroundRemoteInterface
{
  constructor(deps: YoutubeToolbarSessionDeps) {
    super({ deps, initialState: {} });
  }

  isToolbarHidden(): boolean {
    return this.deps.storage.read("toolbar-hidden");
  }

  hideToolbar(): void {
    this.deps.storage.set("toolbar-hidden");
  }

  isTimelinePinned(): boolean {
    return this.deps.storage.read("slider-pinned");
  }

  pinTimeline(): void {
    this.deps.storage.set("slider-pinned");
  }
}
