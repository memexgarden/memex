import type { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { ClientRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import type {
  ContentScriptServices,
  UIServicesDeps,
} from "@/features/core/live/services/content-script/types";
import { BrowserGlobalUIService } from "@/features/global-ui-state/services/browser-global-ui-service";
import { IconsService } from "@/features/icons/services/icons-service";
import { KeyboardShortcutsService } from "@/features/keyboard-shortcuts/services/keyboard-shortcuts-service";
import { LocalStorageStorage } from "@/features/local-storage/storage/local-storage-storage";
import {
  fetchMobileProxiedAssetDataUri,
  getMobileProxiedAssetDataUri,
  getMobileProxiedAssetsVersion,
  shouldProxyMobileAssetUrl,
  subscribeToMobileProxiedAssets,
} from "@/features/mobile-browser/ui/mobile-asset-proxy-client";
import { BrowserLocationService } from "@/features/settings/services/browser-location-service";
import { BrowserFileService } from "@/features/ui-environment/services/browser-file-service";
import { ClipboardService } from "@/features/ui-environment/services/clipboard-service";
import { WebExtensionService } from "@/features/web-extension-api/services/web-extension-service";
import {
  createLazyAdminUpdate,
  createLazyContentExtraction,
  createLazyVideo,
} from "./site-shell-lazy-services";
import type { SiteShellBackground, SiteShellServices } from "./types";

/** Only what the buttons of a site use. The full in-page UI builds its own. */
export function createSiteShellServices({
  bgModules,
  keyboardShortcuts,
  logger,
  runtimeConfig,
}: {
  bgModules: SiteShellBackground;
  keyboardShortcuts: SiteShellServices["keyboardShortcuts"] | undefined;
  logger: ConsoleLoggerService;
  runtimeConfig: ClientRuntimeConfig;
}): SiteShellServices {
  const deps: UIServicesDeps = {
    window,
    document,
    webExtAPIs: chrome,
    bgModules,
    runtimeConfig,
    // Their services ask for no other one of the full in-page UI.
    getServices: () => services as ContentScriptServices,
  };
  const services: SiteShellServices = {
    logger,
    runtimeConfig,
    adminUpdate: createLazyAdminUpdate(),
    browserFile: new BrowserFileService({
      document,
      createFileReader: () => new FileReader(),
      createObjectUrl: (blob) => URL.createObjectURL(blob),
      revokeObjectUrl: (objectUrl) => URL.revokeObjectURL(objectUrl),
    }),
    browserLocation: new BrowserLocationService({ window }),
    clipboard: new ClipboardService({
      clipboard: navigator.clipboard,
      document,
      createClipboardItem:
        typeof ClipboardItem === "undefined"
          ? undefined
          : (data) => new ClipboardItem(data),
    }),
    contentExtraction: createLazyContentExtraction(deps),
    globalUIBrowser: new BrowserGlobalUIService(),
    icons: new IconsService({
      ...deps,
      mobileAssetProxy: {
        fetchMobileProxiedAssetDataUri,
        getMobileProxiedAssetDataUri,
        getMobileProxiedAssetsVersion,
        shouldProxyMobileAssetUrl,
        subscribeToMobileProxiedAssets,
      },
    }),
    keyboardShortcuts: keyboardShortcuts ?? new KeyboardShortcutsService(deps),
    localStorage: new LocalStorageStorage({ storage: chrome.storage.local }),
    video: createLazyVideo(),
    webExtension: new WebExtensionService({
      runtime: chrome.runtime,
      windowObject: window,
      getChromeRuntime: () => chrome.runtime,
    }),
  };
  return services;
}
