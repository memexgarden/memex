import {
  SETTINGS_CONFIG,
  type ShortcutActionId,
} from "@app/common/features/users/types";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { KeyDisplayLogic } from "@/features/core/ui/components/key-display/logic";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
} from "@/features/core/ui/components/responsive-menu";
import { useResponsiveOverlay } from "@/features/core/ui/components/responsive-menu/surface";
import { useFrontendApp } from "@/features/core/ui/frontend-app-context";
import { SystemTooltipSetting } from "../sidebar/system-tooltip-setting";
import type { HighlightingTooltipLogic } from "./logic";

const doubleTap = (keys: string[] | null) =>
  keys && [...keys, keys[keys.length - 1]];

/** The "…" menu of the selection toolbar, a bottom sheet on phones. */
export function SelectionToolbarMenu({
  mobile,
  logic,
  portalRoot,
}: {
  mobile: boolean;
  logic: HighlightingTooltipLogic;
  portalRoot?: HTMLElement;
}) {
  const state = useLogicState(logic);
  const { globalLogic } = useUIContext<BaseGlobalUILogicType>();
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const shortcutActions =
    settings?.shortcuts.actions ?? SETTINGS_CONFIG.shortcuts.actions;
  const getActionKeys = (shortcutId: ShortcutActionId) => {
    const shortcutAction = shortcutActions.find(
      (action) => action.id === shortcutId,
    );

    return shortcutAction?.config.enabled
      ? shortcutAction.config.shortcut
      : null;
  };
  const createHighlightKeys = getActionKeys("createHighlight");
  const moreMenuOverlay = useResponsiveOverlay({
    kind: "menu",
    isOpen: state.isMoreMenuOpen,
    onClose: logic.closeMoreMenu,
    targetRef: state.moreButtonElement,
    placement: "bottom-end",
    offset: 5,
    portalContainer: portalRoot,
    documentSurface: "injected",
    disableOverlayRegistration: true,
  });
  const moreMenuItems = [
    {
      id: "hide",
      label: "Hide",
      action: logic.closeTooltipByEscape,
      hotkeys: ["Escape"],
    },
    {
      id: "disable-session",
      label: "Disable in this session",
      action: () => logic.closeTooltip(false),
      hotkeys: ["Shift", "Escape"],
    },
    {
      id: "block-page",
      label: "Block on this page",
      action: () => {
        void logic.blockHighlightTooltipOnCurrentPage();
      },
    },
    {
      id: "show-only-my-notes",
      label: state.showOnlyMyNotes ? "Show all notes" : "Show only my notes",
      action: logic.toggleShowOnlyMyNotes,
      hotkeys: doubleTap(getActionKeys("createAnnotation")),
    },
    {
      id: "enable-tooltip",
      label: "Enable tooltip",
      action: () => {
        void logic.enableHighlightTooltip();
      },
      hotkeys: createHighlightKeys,
      tooltipContent: "Activate via hotkey when no text selected",
    },
    {
      id: "enable-auto-highlights",
      label: "Enable Auto-highlights",
      action: logic.toggleAutoHighlightMode,
      hotkeys: doubleTap(createHighlightKeys),
      tooltipContent: "Activate by double tapping hotkey when no text selected",
    },
  ];
  const menuHotkeyCodes = mobile
    ? []
    : [...new Set(moreMenuItems.flatMap((item) => item.hotkeys ?? []))];
  const app = useFrontendApp();
  const { state: menuHotkeyLabels } = useLogic({
    LogicClass: KeyDisplayLogic,
    deps: { bgModules: app.api.background, logger: app.services.logger },
    inputs: { keys: menuHotkeyCodes },
  });
  const renderMenuShortcut = (keys: string[] | null | undefined) => {
    if (!keys?.length) return null;

    const labels = keys.map(
      (key) => menuHotkeyLabels.formattedKeys[menuHotkeyCodes.indexOf(key)],
    );
    return labels.every((label) => label != null) ? (
      <MenuShortcut>{labels.join("")}</MenuShortcut>
    ) : null;
  };
  if (!state.isMoreMenuOpen || !state.moreButtonElement) return null;
  return (
    <Menu {...moreMenuOverlay.rootProps} modal={false}>
      <MenuPopup
        anchor={state.moreButtonElement}
        {...moreMenuOverlay.positionProps}
        portalProps={moreMenuOverlay.portalProps}
        {...moreMenuOverlay.popupProps}
        {...moreMenuOverlay.focusProps}
        {...moreMenuOverlay.menuPopupProps}
        data-overlay-id="highlight-options"
        onMouseDown={(event) => event.preventDefault()}
        aria-label="Highlight options"
        className="w-max max-w-(--available-width)"
      >
        {mobile &&
          !state.pendingPdfImageSelectionId &&
          !state.clickedSelectorId && (
            <SystemTooltipSetting
              inSheet={false}
              showIcon={false}
              savedChoice={state.systemTooltipEnabled}
            />
          )}
        {moreMenuItems.map((item) => (
          <LazyTooltip
            render={
              <MenuItem
                closeOnClick={false}
                onClick={() => logic.runMoreMenuAction(item.action)}
              >
                {item.label}
                {!mobile && renderMenuShortcut(item.hotkeys)}
              </MenuItem>
            }
            key={item.id}
            side="left"
            align="center"
            sideOffset={4}
            content={mobile ? undefined : item.tooltipContent}
          />
        ))}
      </MenuPopup>
    </Menu>
  );
}
