import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ContentScriptServices } from "@/features/core/live/services/content-script/types";
import type { ContentScriptGlobalUIState } from "@/features/global-ui-state/ui/content-script-logic-types";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import type { AttachedApp } from "@/features/global-ui-state/ui/content-script-logic-types";
import type { SettingsGlobalPluginInterface } from "@/features/settings/types";
import type { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import type { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { InPageStandbyHandoff, StandbyTriggerHandoff } from "../../types";
import type { Mount } from "../shadow-dom-container";

/**
 * The state of the full in-page UI, so its components run on the shell too.
 * What the shell does not follow keeps its first value until that UI attaches.
 */
export type SiteShellState = ContentScriptGlobalUIState;

export type SiteShellBackground = BackgroundModuleRemoteInterfaces;

/** The services of the full in-page UI that a site can use before it. */
export type SiteShellServices = Pick<
  ContentScriptServices,
  | "adminUpdate"
  | "arxiv"
  | "browserFile"
  | "browserLocation"
  | "clipboard"
  | "facebook"
  | "globalUIBrowser"
  | "icons"
  | "instagram"
  | "keyboardShortcuts"
  | "linkedin"
  | "localStorage"
  | "logger"
  | "reddit"
  | "runtimeConfig"
  | "tiktok"
  | "twitter"
  | "video"
  | "webExtension"
  | "xVideoSummary"
  | "youtubeShorts"
> & {
  /** The rest answers at once, so its code cannot load later. The shell saves no page and needs none of it. */
  contentExtraction: Pick<
    ContentScriptServices["contentExtraction"],
    "fetchImage" | "getPageEntityData" | "getPageMetadata"
  >;
};

/** The small app on the page, which the full in-page UI attaches to. */
export interface SiteShellAttachment extends Pick<
  InPageStandbyHandoff,
  "handleToolbarShown"
> {
  /** The full Logic starts. From now on a failure needs a new small app. */
  handleStart(): void;
  /** The one state of both, with the events for the full Logic. */
  app: AttachedApp;
  bgModules: SiteShellBackground;
  transport: WebExtensionRpcTransport;
  /** The full UI adds its services to this object, so every part has them. */
  services: SiteShellServices;
  settings: SettingsGlobalPluginInterface;
  mount: Pick<Mount, "host" | "shadow">;
  logger: ConsoleLoggerService;
  /** Aborts when the app leaves the page. */
  signal: AbortSignal;
  addCleanup(cleanup: () => void | Promise<void>): void;
  trigger: StandbyTriggerHandoff;
  /** Opens the tags of the saved post as soon as the full Logic can. */
  openSaveTagPicker(): void;
  /** The full UI shows the messages from now on. */
  handleUiMounted(): void;
  handleToolbarReady(): void;
  /** The full UI handles every event from now on. */
  handleUiReady(logic: ContentScriptGlobalUILogic): void;
  /** Takes the whole app off the page. */
  dispose(): void;
}

export interface FullUiModule {
  /** It rejects when that UI did not start. */
  attachInPageUi(attachment: SiteShellAttachment): Promise<void>;
}
