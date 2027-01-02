import { MobileSearchBox } from "@/features/search/ui/mobile-search-box";
import type { getDashboardSearchBarLayout } from "./dashboard-search-bar-layout";
import type { getDashboardSearchBarState } from "./dashboard-search-bar-state";
import type { SearchComponentInnerProps } from "./search-component-props";
import { DashboardSearchDraftInput } from "./search-composer-input";
import type { getDashboardLayoutFlags } from "./search-dashboard-layout-flags";
import type { getSearchFilterAndShareFlags } from "./search-filter-and-share-flags";
import { SearchModeToggle } from "./search-mode-toggle";
import type { useSearchComponentInnerCore } from "./use-search-component-inner-core";
import { GroupSeparator } from "@/features/core/ui/coss/group";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { useUICapabilities } from "@/features/core/live/ui/ui-capabilities";

type DashboardTopBarSearchControlProps = {
  props: SearchComponentInnerProps;
  keepsSearchModeSheetMounted: boolean;
} & Pick<
  ReturnType<typeof getDashboardSearchBarState>,
  | "handleDashboardMobileSearchFrameBlur"
  | "isSearchBarImportRunning"
  | "isCollapsedMobileSearchFrame"
  | "isDashboardMobileSearchOpenLayout"
  | "isMobileGlassToolbar"
  | "handleDashboardTopBarSearchInputFocus"
  | "handleDashboardTopBarSearchInputKeyDown"
> &
  Pick<
    ReturnType<typeof getDashboardLayoutFlags>,
    "isSingleColumnDashboard" | "searchPlaceholder" | "isMobilePhoneDashboard"
  > &
  Pick<
    ReturnType<typeof getDashboardSearchBarLayout>,
    "isDashboardMobileSearchCollapsed" | "shouldCompactDashboardSearchInput"
  > &
  Pick<
    ReturnType<typeof useSearchComponentInnerCore>,
    | "dashboardTopBarInputRef"
    | "state"
    | "logic"
    | "searchModeDropdownTarget"
    | "isSearchModeDropdownOpen"
    | "setSearchModeDropdownTarget"
    | "setIsSearchModeDropdownOpen"
    | "searchModeDropdownSurfaceRef"
    | "externalAgentLaunchProvider"
  > &
  Pick<
    ReturnType<typeof getSearchFilterAndShareFlags>,
    "canSearchCurrentPage" | "isPageScopeSelected"
  >;
export const DashboardTopBarSearchControl = ({
  props,
  keepsSearchModeSheetMounted,
  handleDashboardMobileSearchFrameBlur,
  isSearchBarImportRunning,
  isCollapsedMobileSearchFrame,
  isDashboardMobileSearchOpenLayout,
  isMobileGlassToolbar,
  handleDashboardTopBarSearchInputFocus,
  handleDashboardTopBarSearchInputKeyDown,
  isSingleColumnDashboard,
  searchPlaceholder,
  isMobilePhoneDashboard,
  isDashboardMobileSearchCollapsed,
  shouldCompactDashboardSearchInput,
  dashboardTopBarInputRef,
  state,
  logic,
  searchModeDropdownTarget,
  isSearchModeDropdownOpen,
  setSearchModeDropdownTarget,
  setIsSearchModeDropdownOpen,
  searchModeDropdownSurfaceRef,
  externalAgentLaunchProvider,
  canSearchCurrentPage,
  isPageScopeSelected,
}: DashboardTopBarSearchControlProps) => {
  const { ImportProgressButton } = useUICapabilities().dashboard;
  const openAsk =
    (isMobilePhoneDashboard || isMobileGlassToolbar) && props.onOpenAsk != null
      ? () => props.onOpenAsk?.(state.draftQuery)
      : logic.openConfiguredExternalAgentChat;
  const input = (
    <DashboardSearchDraftInput
      unstyled={isMobileGlassToolbar}
      ref={dashboardTopBarInputRef}
      value={state.draftQuery}
      placeholder={isDashboardMobileSearchCollapsed ? "" : searchPlaceholder}
      disabled={state.isSharedQueryLocked}
      readOnly={isDashboardMobileSearchCollapsed}
      onMouseDown={logic.clearFocusedResultSelection}
      onFocus={handleDashboardTopBarSearchInputFocus}
      onClick={
        isDashboardMobileSearchCollapsed
          ? logic.openDashboardMobileSearch
          : undefined
      }
      onKeyDown={handleDashboardTopBarSearchInputKeyDown}
      onDraftQueryChange={logic.clearFocusedResultSelection}
      onDraftQueryCommit={logic.setDraftQuery}
    />
  );
  return (
    <div
      data-search-input-frame="true"
      data-testid={"dashboard-search-input-frame"}
      onBlur={handleDashboardMobileSearchFrameBlur}
      className={cn(
        "relative",
        "box-border",
        isSearchBarImportRunning ? "pl-8" : "pl-0",
        isCollapsedMobileSearchFrame
          ? cn("flex-none", "w-14.5", "max-w-14.5", "min-w-14.5")
          : isDashboardMobileSearchOpenLayout ||
              (isSingleColumnDashboard && !isDashboardMobileSearchCollapsed)
            ? cn("flex-auto", "w-auto", "max-w-none", "min-w-0")
            : shouldCompactDashboardSearchInput ||
                isDashboardMobileSearchCollapsed
              ? cn("flex-none", "w-60", "max-w-60", "min-w-45")
              : cn("flex-none", "w-100", "max-w-100", "min-w-45"),
        undefined,
      )}
    >
      <div
        aria-hidden={!isSearchBarImportRunning}
        className={cn(
          "absolute",
          "top-1",
          "left-0",
          "w-8",
          "h-8",
          isSearchBarImportRunning
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none",
          undefined,
        )}
      >
        {isSearchBarImportRunning ? (
          <ImportProgressButton
            progress={null}
            isImportActive
            ariaLabel="Importing URL"
            showPrimaryChrome
          />
        ) : null}
      </div>
      <MobileSearchBox
        context="dashboard"
        desktop={
          isMobileGlassToolbar
            ? undefined
            : {
                importing: isSearchBarImportRunning,
                controls: !isDashboardMobileSearchCollapsed && (
                  <>
                    <GroupSeparator />
                    <SearchModeToggle
                      inline
                      showTriggerIcon={!props.isMobileReaderSearch}
                      mode={state.searchMode}
                      canSearchCurrentPage={canSearchCurrentPage}
                      isPageScopeSelected={isPageScopeSelected}
                      onSelectPageScope={() =>
                        void logic.selectDashboardContentScope("page")
                      }
                      disabled={state.isSharedQueryLocked}
                      iconOnly={
                        shouldCompactDashboardSearchInput ||
                        isMobilePhoneDashboard
                      }
                      dropdown
                      dropdownTarget={searchModeDropdownTarget}
                      isDropdownOpen={isSearchModeDropdownOpen}
                      onDropdownTargetChange={setSearchModeDropdownTarget}
                      onDropdownOpenChange={setIsSearchModeDropdownOpen}
                      onDropdownSurfaceElementChange={(element) => {
                        searchModeDropdownSurfaceRef.current = element;
                      }}
                      onModeChange={logic.setSearchMode}
                      onAskSelected={
                        props.isMobileReaderSearch ? undefined : openAsk
                      }
                      askInCurrentChat={logic.shouldAskInCurrentChat(
                        state.hasComposerHostConnection,
                        externalAgentLaunchProvider,
                      )}
                    />
                  </>
                ),
              }
        }
        mode={state.searchMode}
        disabled={state.isSharedQueryLocked}
        collapsed={isDashboardMobileSearchCollapsed}
        portalContainer={props.shadowRoot ?? document.body}
        keepsSheetMounted={keepsSearchModeSheetMounted}
        sheetRef={(element) => {
          searchModeDropdownSurfaceRef.current = element;
        }}
        onSelect={(mode) => {
          if (mode === "ask") void openAsk();
          else logic.setSearchMode(mode);
        }}
      >
        {input}
      </MobileSearchBox>
    </div>
  );
};
