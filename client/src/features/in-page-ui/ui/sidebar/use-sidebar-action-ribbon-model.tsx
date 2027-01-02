import type { Props } from ".";
import type { SidebarPageContext } from "./use-sidebar-page-context";
import type { SidebarLogicAndSettings } from "./use-sidebar-logic-and-settings";
import type { SidebarTranscriptAndPointerEffects } from "./use-sidebar-transcript-and-pointer-effects";
import type { SidebarDisplayState } from "./sidebar-display-state";
import { buildActionRibbonButtonConfigs } from "./sidebar-action-ribbon-button-configs";
import { createSidebarActionTooltips } from "./sidebar-action-tooltips";
import { SidebarAutoHighlightRibbonControl } from "./sidebar-auto-highlight-ribbon-control";
import type { ButtonConfig } from "./sidebar-button-config";
import { normalizeComparableUrl } from "../../utils/sidebar-url";
import {
  useCancelPageDeleteOnEscape,
  useSidebarOverlayEscapeRegistration,
} from "./use-sidebar-escape-handlers";
import {
  useOverlay,
  type Placement,
} from "@/features/core/ui/components/overlay";
import { resolveSidebarPageSummary } from "../../utils/sidebar-page-summary";
import { SettingsIcon } from "@/features/icons/ui";
import type { UIThemePreference } from "@/features/ui-theme/utils/ui-theme-bootstrap";

type ThemePreferenceOption = UIThemePreference;

export const useSidebarActionRibbonModel = (
  props: Props,
  page: SidebarPageContext,
  logics: SidebarLogicAndSettings,
  transcript: SidebarTranscriptAndPointerEffects,
  display: SidebarDisplayState,
) => {
  const {
    globalLogic,
    colorThemePreference,
    isMobile,
    pageReadyForStorageOps,
    currentContentEntity,
    autoTaggingProcessing,
    isOptimisticallySaved,
    pendingDeleteContentEntityId,
    showDeletePageConfirmation,
    currentPageNotes,
    pageLocation,
    isMobileBrowser,
    shouldUsePhoneShell,
  } = page;
  const {
    logic,
    state,
    shortcutsSettings,
    hasActiveLibraryAutoTaggingRules,
    highlightColorsArray,
    defaultHighlightColorId,
    triggerPosition,
    shouldHideActionBarTooltips,
    viewLogic,
    isMoreMenuOpen,
    isSidebarMenuOpen,
    suppressSaveDeleteHover,
    isAutoHighlightColorPickerOpen,
    sidebarOverlayId,
    sidebarMenuButtonElement,
  } = logics;
  const { shouldShowTranscriptAction, transcriptReaderContent } = transcript;
  const { isContentViewerRoute, shouldPreventReaderSidebarEscapeClose } =
    display;

  const noteCount = currentPageNotes.noteCount;
  const hasNotes = noteCount > 0;
  const isAutoTagging =
    hasActiveLibraryAutoTaggingRules &&
    autoTaggingProcessing?.overallStatus !== "failed" &&
    (autoTaggingProcessing?.autoTaggingStatus === "pending" ||
      autoTaggingProcessing?.autoTaggingStatus === "running");
  const isMobileShareSavedPage =
    isMobileBrowser &&
    normalizeComparableUrl(props.mobileBrowserNavigation?.savedUrl) ===
      normalizeComparableUrl(pageLocation.pageHref);
  const {
    tagCount,
    tagsCountLabel,
    isPageSaved: saved,
  } = resolveSidebarPageSummary({
    page: currentContentEntity,
    isOptimisticallySaved: isOptimisticallySaved || isMobileShareSavedPage,
    personalNoteCount: currentPageNotes.personalCount,
  });
  const isPageSaved = saved && !page.pageSaveFailed;
  const isDeletePendingForCurrentPage =
    currentContentEntity?.id != null &&
    pendingDeleteContentEntityId === currentContentEntity.id;
  const isPageScopedActionDisabled = !pageReadyForStorageOps;
  const {
    getTooltip,
    getStaticTooltip,
    getAutoHighlightToggleTooltip,
    getSearchTooltip,
    getAskTooltip,
  } = createSidebarActionTooltips({
    shouldHideActionBarTooltips,
    shortcutsSettings,
  });
  useCancelPageDeleteOnEscape({ logic, showDeletePageConfirmation });

  const actionBarTooltipPlacement: Placement =
    state.mode === "sidebar"
      ? "left"
      : triggerPosition === "top"
        ? "bottom"
        : "top";
  const shouldShowSaveDeleteAffordance =
    isPageSaved && !isDeletePendingForCurrentPage && !suppressSaveDeleteHover;

  const { accountMenu, dashboard } = props.uiCapabilities;
  const preloadSettings = () =>
    dashboard.preloadSettings(props.bgModules.errorHandling);

  const buttonConfigs = buildActionRibbonButtonConfigs({
    pageSaveFailed: page.pageSaveFailed,
    isDeletePendingForCurrentPage,
    isPageSaved,
    shouldShowSaveDeleteAffordance,
    getTooltip,
    getStaticTooltip,
    getSearchTooltip,
    getAskTooltip,
    actionBarTooltipPlacement,
    isPageScopedActionDisabled,
    viewLogic,
    isAutoTagging,
    tagCount,
    tagsCountLabel,
    hasTags: tagCount > 0,
    isTagPickerOpen: state.isTagPickerOpen,
    mode: state.mode,
    shouldShowTranscriptAction,
    transcriptReaderContent,
    hasNotes,
    totalNotesLabel: currentPageNotes.totalLabel,
    noteCount,
    isContentViewerRoute,
    events: props.events,
    isSidebarMenuOpen,
    isMobile,
    isMoreMenuOpen,
    // A failed load shows in the menu, which captures it and offers a retry.
    preloadAccountMenu: () => void accountMenu.preloadAccountMenu("popup"),
    preloadSettings,
  });

  const moreButtonConfigs: ButtonConfig[] = [
    {
      icon: SettingsIcon,
      label: "Open Settings",
      tooltip: "Open Settings",
      onClick: () => {
        viewLogic.openSettingsFromMenu();
      },
      onPreload: preloadSettings,
      tab: "settings",
    },
  ];
  const autoHighlightToggleTooltip = getAutoHighlightToggleTooltip();
  const autoHighlightRibbonControl = (
    <SidebarAutoHighlightRibbonControl
      logic={logic}
      viewLogic={viewLogic}
      highlightColorsArray={highlightColorsArray}
      defaultHighlightColorId={defaultHighlightColorId}
      isAutoHighlightColorPickerOpen={isAutoHighlightColorPickerOpen}
      portalRoot={props.portalRoot}
      autoHighlightToggleTooltip={autoHighlightToggleTooltip}
      actionBarTooltipPlacement={actionBarTooltipPlacement}
    />
  );
  useSidebarOverlayEscapeRegistration({
    mode: state.mode,
    shouldPreventReaderSidebarEscapeClose,
    shouldUsePhoneShell,
    globalLogic,
    viewLogic,
    sidebarOverlayId,
  });

  const currentThemePreference = colorThemePreference ?? "system";

  const setThemePreference = (preference: ThemePreferenceOption) => {
    void props.globalLogic.setColorThemePreference(preference);
  };

  const popoverOverlay = useOverlay({
    kind: "popover",
    documentSurface: "injected",
    isOpen: isMoreMenuOpen,
    onClose: () => viewLogic.setMoreMenuOpen(false),
    targetRef: sidebarMenuButtonElement,
    placement: triggerPosition === "top" ? "bottom-end" : "top-end",
    zIndex: 10002,
    portalContainer: props.portalRoot,
  });

  return {
    isPageSaved,
    tagCount,
    tagsCountLabel,
    buttonConfigs,
    moreButtonConfigs,
    autoHighlightRibbonControl,
    currentThemePreference,
    setThemePreference,
    popoverOverlay,
  };
};

export type SidebarActionRibbonModel = ReturnType<
  typeof useSidebarActionRibbonModel
>;
