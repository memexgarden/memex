import { getUntracked } from "proxy-compare";
import { useLogic } from "@/features/core/logic/use-logic";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { isMemexGetStartedPage } from "@/features/core/utils/memex-url-utils";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { isTriggerBlockedForUrl } from "../../utils/sidebar-page-summary";
import {
  isSidebarTriggerBlocked,
  resolveSidebarOnboardingState,
} from "../sidebar/sidebar-onboarding-state";
import { SidebarPageLocationLogic } from "../sidebar/sidebar-page-location-logic";
import { resolveSidebarSettingValues } from "../sidebar/sidebar-setting-values";
import { LazySidebarShellLogic } from "./lazy-sidebar-shell-logic";
import { loadFullSidebar } from "./load-full-sidebar";
import { preloadSidebar as preloadSidebarCode } from "../preload-sidebar";
import { StandbySidebarTrigger } from "./standby-sidebar-trigger";
import type { FullSidebar, InPageSidebarProps } from "./types";

/**
 * The sidebar of a page that may never open it. Until a person or the page
 * needs the sidebar, only its corner button is there.
 */
export function LazySidebarShell({
  onFullCapabilitiesLoaded,
  loadSidebar = loadFullSidebar,
  preloadSidebar = preloadSidebarCode,
  ...props
}: InPageSidebarProps & {
  loadSidebar?: () => Promise<FullSidebar>;
  preloadSidebar?: typeof preloadSidebarCode;
}) {
  const { globalLogic, bgModules, events, standbyTrigger } = props;
  const globalState = useLogicState(globalLogic);
  const settings = useLogicState(globalLogic.plugins.settings).settings;
  const { state: pageLocation } = useLogic({
    LogicClass: SidebarPageLocationLogic,
    deps: { globalReader: globalLogic.reader },
    inputs: { mobileBrowserUrl: props.mobileBrowserNavigation?.url },
  });
  const {
    loadState,
    extensionInvalidated,
    isMobile,
    showPermissionRequest,
    showDeletePageConfirmation,
  } = globalState;
  const pageReadyForStorageOps = globalState.pageReadyForStorageOps === true;
  const currentUrl =
    resolveCurrentContentEntity(globalState)?.url ?? pageLocation.pageHref;
  const isGetStartedPage = isMemexGetStartedPage(currentUrl);
  // It holds also when the activation intro can show, which is a part of it.
  const { shouldLoadOnboardingResumeOverlay } = resolveSidebarOnboardingState({
    user: globalState.user,
    currentUrl,
    isGetStartedPage,
    useMobileActionBarLayout: isMobile,
    extensionInvalidated,
    pageReadyForStorageOps,
  });
  const showsOtherThanTrigger =
    props.forceInitialSidebarOpen === true ||
    props.useDocumentFlowSidepanel === true ||
    props.renderMode === "mobile-browser" ||
    props.hostEnvironment === "obsidian" ||
    props.hostEnvironment === "obsidian-embed" ||
    isMobile ||
    Boolean(showPermissionRequest);

  const { logic, state } = useLogic({
    LogicClass: LazySidebarShellLogic,
    deps: { bgModules, events, globalLogic },
    inputs: {
      loadSidebar,
      preloadSidebar,
      loadState,
      needsSidebar:
        showsOtherThanTrigger ||
        shouldLoadOnboardingResumeOverlay ||
        Boolean(extensionInvalidated) ||
        Boolean(showDeletePageConfirmation),
      onFullCapabilitiesLoaded,
      onSidebarReady: props.onSidebarReady,
      standbyTrigger,
      uiCapabilities: props.uiCapabilities,
    },
  });

  if (state.sidebar) {
    // The tracked state would give each component of the capabilities as a proxy.
    const { Sidebar, uiCapabilities } =
      getUntracked(state.sidebar) ?? state.sidebar;
    return (
      <Sidebar
        {...props}
        uiCapabilities={uiCapabilities}
        onSidebarReady={logic.handleLoadedSidebarReady}
        standbyTrigger={logic.triggerHandoff}
      />
    );
  }

  const { sidebarTriggerSetting, triggerPosition, triggerSize } =
    resolveSidebarSettingValues({
      highlightColorsSetting: settings?.highlightColors,
      inpageUiSettings: settings?.inpageUi,
    });
  const isBlocked = isSidebarTriggerBlocked({
    isTriggerBlockedBySettings: isTriggerBlockedForUrl(
      sidebarTriggerSetting?.config,
      currentUrl,
    ),
    setForceOpen: false,
  });
  const canShowTrigger =
    Boolean(extensionInvalidated) ||
    (!isBlocked &&
      loadState === "success" &&
      (pageReadyForStorageOps || pageLocation.isTwitterHomeTimelinePage));
  if (showsOtherThanTrigger || isGetStartedPage || !canShowTrigger) return null;

  return (
    <StandbySidebarTrigger
      events={events}
      globalLogic={globalLogic}
      logic={logic}
      triggerPosition={triggerPosition}
      triggerSize={triggerSize}
      standbyTrigger={standbyTrigger}
    />
  );
}
