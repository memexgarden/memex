import type { BackgroundModuleRemoteInterface } from "@/features/core/live/background-worker/common";

/** Why the extension asks Chrome for access to websites. */
export type PermissionReason = "auto-update" | "video-transcription";

export interface WebExtensionBackgroundRemoteInterface extends BackgroundModuleRemoteInterface<WebExtensionBackgroundEvents> {
  openPermissionPrompt(args: { reason: PermissionReason }): Promise<void>;
  openTab(args: { url: string }): Promise<void>;
  notifyWhenCustomElementDefined(args: {
    tagName: string;
    eventName: string;
  }): Promise<void>;
}

export interface WebExtensionBackgroundState {}

export type WebExtensionBackgroundEvents = {
  openPermissionPrompt: {
    reason: PermissionReason;
  };
  openTab: {
    url: string;
  };
};
