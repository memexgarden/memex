import type { ReactElement } from "react";
import {
  SETTINGS_CONFIG,
  type ShortcutActionId,
} from "@app/common/features/users/types";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { KeyDisplay } from "@/features/core/ui/components/key-display";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { DeleteHighlightTooltipContent } from "./delete-highlight-tooltip-content";
import {
  HighlightColorPopup,
  type HighlightColorPickerOption,
} from "./highlight-color-popup";
import type { HighlightingTooltipLogic } from "./logic";
import { SelectionToolbarMenu } from "./selection-toolbar-menu";
import type { SelectionToolbarAction } from "./selection-toolbar-types";
import { UndoNotice } from "./undo-highlight-tooltip";

const HINT_SHORTCUTS: Record<
  Exclude<SelectionToolbarAction, "delete">,
  ShortcutActionId
> = {
  highlight: "createHighlight",
  note: "createAnnotation",
  ask: "askAi",
};

/** The hover hint of a toolbar button: its shortcut, or how to delete. */
function ButtonHint({
  action,
  render,
  portalRoot,
}: {
  action: SelectionToolbarAction;
  render: ReactElement;
  portalRoot?: HTMLElement;
}) {
  const { globalLogic } = useUIContext<BaseGlobalUILogicType>();
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const shortcuts =
    settings?.shortcuts.actions ?? SETTINGS_CONFIG.shortcuts.actions;
  const shortcut =
    action !== "delete" &&
    shortcuts.find(({ id }) => id === HINT_SHORTCUTS[action])?.config;
  return (
    <LazyTooltip
      render={render}
      portalContainer={portalRoot}
      side="top"
      align="center"
      sideOffset={4}
      content={
        action === "delete" ? (
          <DeleteHighlightTooltipContent />
        ) : shortcut && shortcut.enabled ? (
          <KeyDisplay keys={shortcut.shortcut} />
        ) : undefined
      }
    />
  );
}

/** The colour list and the "…" menu, which open next to their buttons. */
function Menus({
  mobile,
  logic,
  portalRoot,
  colors,
  selectedColorId,
}: {
  mobile: boolean;
  logic: HighlightingTooltipLogic;
  portalRoot?: HTMLElement;
  colors: HighlightColorPickerOption[];
  selectedColorId: number;
}) {
  const state = useLogicState(logic);
  return (
    <>
      <HighlightColorPopup
        colors={colors}
        selectedColorId={selectedColorId}
        isOpen={state.isColorPickerOpen}
        onClose={logic.closeColorPicker}
        onSelectColor={(colorId) => void logic.selectColor(colorId)}
        onOpenSettings={logic.openSettings}
        portalRoot={portalRoot}
        overlayId="highlight-color-picker"
        anchor={state.colorButtonElement}
      />
      <SelectionToolbarMenu
        mobile={mobile}
        logic={logic}
        portalRoot={portalRoot}
      />
    </>
  );
}

/** What loads after the selection toolbar shows (`lazy-tooltip-parts.ts`). */
export const selectionToolbarParts = { ButtonHint, Menus, UndoNotice };
