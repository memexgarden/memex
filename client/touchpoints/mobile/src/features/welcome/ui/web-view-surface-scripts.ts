import type { WelcomeScreenContext } from "./welcome-screen-sessions";
import {
  getHostEnvironment,
  getMainHostEnvironment,
  getMobileDashboardUrl,
} from "./native-session-values";
import { createMobileShellColorThemeSyncMessage } from "@app/common/features/mobile-browser/types";
import {
  buildMobileNativeBridgeDispatchScript,
  buildMobileShellColorThemeSyncDispatchScript,
  type MobileNativeDispatchMessage,
} from "../utils/native-dispatch-scripts";
import {
  buildHostEnvironmentChangeScript,
  buildNativeSafeAreaInsetScript,
  buildMobileWebViewDocumentStartedScript,
  buildMobileWebViewLoadingOverlayRemovalScript,
  buildOriginGuardedScript,
} from "../utils/web-view-injected-scripts";
import { MobileBrowserWebViewSurface } from "../utils/web-view-state-types";
export const removeChildWebViewLoadingOverlay = (
  deps: Pick<WelcomeScreenContext, "getInputs">,
) => {
  deps
    .getInputs()
    .childWebViewRef.current?.injectJavaScript(
      buildMobileWebViewLoadingOverlayRemovalScript(),
    );
};
/**
 * Android runs the document-start script once, from `onPageStarted`. The
 * previous document can still be the current one then, so the script is lost
 * with it and the new document never announces itself. After the load the new
 * document is the current one. One that announced itself does nothing.
 */
export const announceLoadedChildDocument = (
  deps: Pick<WelcomeScreenContext, "getInputs">,
) => {
  deps
    .getInputs()
    .childWebViewRef.current?.injectJavaScript(
      `${buildMobileWebViewDocumentStartedScript()}true;`,
    );
};
export const injectJavaScriptIntoWebViewSurface = (
  deps: Pick<WelcomeScreenContext, "getInputs">,
  target: MobileBrowserWebViewSurface,
  script: string,
) => {
  const targetWebView =
    target === "child"
      ? deps.getInputs().childWebViewRef.current
      : target === "auth"
        ? deps.getInputs().authWebViewRef.current
        : target === "sidebar"
          ? deps.getInputs().sidebarWebViewRef.current
          : target === "bridge"
            ? null
            : deps.getInputs().webViewRef.current;
  targetWebView?.injectJavaScript(script);
};
/** Memex pages in the main and sidebar web views lift their bottom bars above the Android navigation bar. */
export const syncNativeSafeAreaInsetToWebViews = (
  deps: Pick<WelcomeScreenContext, "services" | "getInputs">,
) => {
  const script = buildOriginGuardedScript(
    new URL(getMobileDashboardUrl(deps)).origin,
    buildNativeSafeAreaInsetScript(deps.getInputs().nativeBottomSafeAreaInset),
  );
  deps.getInputs().webViewRef.current?.injectJavaScript(script);
  deps.getInputs().sidebarWebViewRef.current?.injectJavaScript(script);
};
/** A split screen or a foldable can change the device while the dashboard is open. */
export const syncHostEnvironmentToMainWebView = (
  deps: Pick<WelcomeScreenContext, "services" | "getInputs">,
) => {
  const inputs = deps.getInputs();
  inputs.webViewRef.current?.injectJavaScript(
    buildOriginGuardedScript(
      new URL(getMobileDashboardUrl(deps)).origin,
      buildHostEnvironmentChangeScript(
        getMainHostEnvironment(
          getHostEnvironment(deps),
          inputs.background.mobileInstance?.getInstance(),
        ),
      ),
    ),
  );
};
export const syncShellThemeToWebViews = (
  deps: Pick<WelcomeScreenContext, "getInputs">,
) => {
  if (deps.getInputs().globalState.colorThemePreference !== "system") {
    return;
  }

  const script = buildMobileShellColorThemeSyncDispatchScript(
    createMobileShellColorThemeSyncMessage(
      deps.getInputs().globalState.colorTheme,
    ),
  );
  deps.getInputs().webViewRef.current?.injectJavaScript(script);
  deps.getInputs().childWebViewRef.current?.injectJavaScript(script);
  deps.getInputs().sidebarWebViewRef.current?.injectJavaScript(script);
};
export const dispatchBrowserBridgeMessageToWebView = (
  deps: Pick<WelcomeScreenContext, "getInputs">,
  target: MobileBrowserWebViewSurface,
  message: MobileNativeDispatchMessage,
) => {
  injectJavaScriptIntoWebViewSurface(
    deps,
    target,
    buildMobileNativeBridgeDispatchScript(message),
  );
};
