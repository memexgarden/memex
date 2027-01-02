import type { CSContextType } from "@/features/core/live/content-script/types";
import type { StandingSiteButtons } from "@/features/core/live/site-buttons/types";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type {
  InPageStandbyHandoff,
  StandbyTriggerHandoff,
} from "@/features/in-page-ui/types";
import type { Mount } from "@/features/in-page-ui/ui/shadow-dom-mount";

export interface MountedInPageUi {
  dispose(): void | Promise<void>;
  version?: string | null;
}

export interface ContentScriptUiMountContext extends Omit<
  CSContextType,
  "globalState" | "shadowRoot" | "uiCapabilities"
> {
  uiCapabilities?: ExtUICapabilities;
  mount: Mount;
  shadowRoot: ShadowRoot;
  /** False when the small in-page app shows the buttons of the site. */
  showsSiteParts?: boolean;
  /** Tags the post of the save message. It can wait for the full Logic. */
  openSaveTagPicker?: () => void;
  onSidebarReady?: () => void;
  onToolbarReady?: () => void;
  onToolbarShown?: () => number | null;
  standbyTrigger?: StandbyTriggerHandoff;
  /** The buttons of the site from before this UI. */
  siteButtons?: StandingSiteButtons;
}

export interface ContentScriptHotReloadControls {
  reloadUi(reason: string): Promise<{
    status: "ok" | "failed";
    version: string | null;
  }>;
  handleReloadError(error: unknown): void;
  getCurrentUiVersion(): string | null;
  getFailedUiVersion(): string | null;
}

export interface ContentScriptMainOptions {
  mountUi(
    context: ContentScriptUiMountContext,
  ): Promise<MountedInPageUi> | MountedInPageUi;
  uiCapabilities?: ExtUICapabilities;
  setupHotReload?(
    controls: ContentScriptHotReloadControls,
  ): (() => void) | void;
  tolerateInitialUiMountFailure?: boolean;
  /** The standby that loaded this UI, on a page that started without it. */
  standby?: InPageStandbyHandoff;
}
