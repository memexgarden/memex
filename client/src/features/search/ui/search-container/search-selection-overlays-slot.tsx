import type { getDashboardLayoutFlags } from "./search-dashboard-layout-flags";
import type { SearchComponentInnerProps } from "./search-component-props";
import { SearchSelectionOverlays } from "./search-selection-controls";
import type { useSearchComponentInnerCore } from "./use-search-component-inner-core";

type SearchSelectionOverlaysSlotProps = {
  props: SearchComponentInnerProps;
} & Pick<
  ReturnType<typeof useSearchComponentInnerCore>,
  "logic" | "state" | "selectionController" | "multiSelectActionButtonElement"
> &
  Pick<
    ReturnType<typeof getDashboardLayoutFlags>,
    "isSharedSearchMode" | "dashboardViewType"
  >;

/** The menu and tag picker of the selected results, which the search controls open. */
export const SearchSelectionOverlaysSlot = ({
  props,
  logic,
  state,
  selectionController,
  multiSelectActionButtonElement,
  isSharedSearchMode,
  dashboardViewType,
}: SearchSelectionOverlaysSlotProps) =>
  state.isMultiSelectActionMenuOpen || state.isMultiSelectTagPickerOpen ? (
    <SearchSelectionOverlays
      selectionController={selectionController}
      isSharedSearchMode={isSharedSearchMode}
      isMultiSelectActionMenuOpen={state.isMultiSelectActionMenuOpen}
      isMultiSelectTagPickerOpen={state.isMultiSelectTagPickerOpen}
      dashboardViewType={dashboardViewType}
      multiSelectActionBtnRef={multiSelectActionButtonElement}
      shadowRoot={props.shadowRoot}
      onCloseActionMenu={() => logic.setMultiSelectActionMenuOpen(false)}
      onOpenTagPicker={() => logic.setMultiSelectTagPickerOpen(true)}
      onCloseTagPicker={() => logic.setMultiSelectTagPickerOpen(false)}
      onToggleSelectionView={() => void logic.toggleSelectionView()}
      onCopySelectedItems={() => {
        void logic.copySelectedResults();
      }}
      onAddSelectedToAi={() => {
        void logic.addSelectedToAi();
      }}
      onDeleteSelectedEntities={() => {
        void logic.deleteSelectedEntities();
      }}
      onClearSelection={() => void logic.confirmClearSelection()}
      onAddTag={(tag) => {
        void logic.addTagsToSelectedEntities(tag.id, tag.name);
      }}
    />
  ) : null;
