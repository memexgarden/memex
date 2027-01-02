import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import type {
  PageElementServiceInterface,
  WebExtensionNavigationServiceInterface,
} from "../types";
import type {
  WebExtensionBackgroundEvents,
  WebExtensionBackgroundRemoteInterface,
  WebExtensionBackgroundState,
} from "./types";

export interface Deps extends BackgroundModuleDeps {
  navigationService: WebExtensionNavigationServiceInterface;
  pageElementService: PageElementServiceInterface;
}

export class WebExtensionBackgroundLogic extends LogicWithRPC<
  Deps,
  WebExtensionBackgroundState,
  WebExtensionBackgroundEvents,
  WebExtensionBackgroundRemoteInterface
> {
  remoteInterface: WebExtensionBackgroundRemoteInterface =
    this.createRemoteInterface({
      events: this.events,
      openPermissionPrompt: this.openPermissionPrompt,
      openTab: this.openTab,
      notifyWhenCustomElementDefined: this.notifyWhenCustomElementDefined,
    });

  constructor(deps: Deps) {
    super({ deps, initialState: {} });
  }

  async openPermissionPrompt({
    reason,
  }: Parameters<
    WebExtensionBackgroundRemoteInterface["openPermissionPrompt"]
  >[0]): Promise<void> {
    const { navigationService } = this.deps;
    await runBoundaryEffect(
      navigationService.openPopup(
        navigationService.getRuntimeUrl(
          `prompt.html?mode=permissions&reason=${reason}`,
        ),
        { width: 460, height: 560 },
      ),
    );
  }

  async openTab({
    url,
  }: Parameters<
    WebExtensionBackgroundRemoteInterface["openTab"]
  >[0]): Promise<void> {
    await this.deps.navigationService.openTab(url);
  }

  async notifyWhenCustomElementDefined(
    args: Parameters<
      WebExtensionBackgroundRemoteInterface["notifyWhenCustomElementDefined"]
    >[0],
  ): Promise<void> {
    const tabId = this.rpcContext?.callingTabId;
    if (tabId == null) {
      throw new Error("Custom element notification requires a calling tab");
    }
    await this.deps.pageElementService.notifyWhenCustomElementDefined({
      ...args,
      tabId,
    });
  }
}
