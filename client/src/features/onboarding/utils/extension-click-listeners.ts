import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import {
  createSelectionContextMenus,
  runContextMenuAction,
} from "./context-menu-actions";
import { OPEN_PDF_MESSAGE } from "@/features/pdf-open-prompt/types";
import { listenForMessages } from "@/features/web-extension-api/utils/wake-event";
import { openFromExtensionAction } from "./extension-action-navigation";
import { createOpenPdfListener } from "./open-pdf-listener";

export function listenForExtensionClicks({
  onboardingUrl,
  webExtAPIs,
  wakeEvents,
  contentScriptRpcClient,
  services: { auth, contentScripts, errorHandling },
  onExtensionOpened,
  openPdf,
}: Pick<
  BackgroundModuleDeps,
  "webExtAPIs" | "wakeEvents" | "contentScriptRpcClient"
> & {
  services: Pick<
    BackgroundModuleDeps["services"],
    "auth" | "contentScripts" | "errorHandling"
  >;
  onboardingUrl: string;
  onExtensionOpened?: () => void;
  openPdf: Parameters<typeof createOpenPdfListener>[0]["open"];
}): () => void {
  const actionClicked =
    wakeEvents?.actionClicked ?? webExtAPIs.action.onClicked;
  const onActionClicked = (tab: chrome.tabs.Tab) => {
    onExtensionOpened?.();
    return runBoundaryEffect(
      openFromExtensionAction({
        tab,
        onboardingUrl,
        auth,
        contentScripts,
        webExtAPIs,
        contentScriptRpcClient,
      }),
    );
  };
  actionClicked.addListener(onActionClicked);

  createSelectionContextMenus(webExtAPIs.contextMenus);

  const contextMenuClicked =
    wakeEvents?.contextMenuClicked ?? webExtAPIs.contextMenus.onClicked;
  const onContextMenuClicked = (
    info: chrome.contextMenus.OnClickData,
    tab?: chrome.tabs.Tab,
  ) => {
    if (!tab?.id) {
      return;
    }
    runContextMenuAction({
      info,
      contextMenu: contentScriptRpcClient({ tabId: tab.id }).contextMenu,
    });
  };
  contextMenuClicked.addListener(onContextMenuClicked);

  const stopListeningForPdfs = listenForMessages({
    runtime: webExtAPIs.runtime,
    held: wakeEvents?.messages,
    types: [OPEN_PDF_MESSAGE],
    listener: createOpenPdfListener({ open: openPdf, errorHandling }),
  });

  return () => {
    stopListeningForPdfs();
    actionClicked.removeListener(onActionClicked);
    contextMenuClicked.removeListener(onContextMenuClicked);
  };
}
