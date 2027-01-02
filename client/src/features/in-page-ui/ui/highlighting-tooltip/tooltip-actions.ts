import { deleteClickedHighlight } from "./highlight-deletion";
import {
  createTooltipHighlightEffect,
  type CreateHighlightProps,
} from "./highlight-creation";
import {
  selectHighlightColor,
  selectHighlightColorByIndex,
} from "./highlight-color-selection";
import { askAIAboutSelectionEffect } from "./tooltip-ask-ai";
import type {
  AskAIParams,
  HighlightingTooltipCore,
  TooltipTarget,
} from "./tooltip-core";
import { openSidebarSearch } from "./tooltip-requests";
import {
  addCurrentPageToTooltipBlocklist,
  toggleHighlightTooltipSettingEffect,
  turnOnHighlightTooltip,
} from "./tooltip-settings-actions";
import { createTooltipUndo } from "./tooltip-undo";

type TooltipActionsContext = HighlightingTooltipCore & {
  resetTooltipState(): void;
};

/**
 * What the buttons, the keys and the menu of the toolbar do. This code loads
 * after the toolbar shows (`tooltip-loader.ts`).
 */
export function createTooltipActions(core: TooltipActionsContext) {
  const undo = createTooltipUndo(core);
  return {
    undo,
    toggleTooltipSetting: () => toggleHighlightTooltipSettingEffect(core),
    turnOnTooltip: () => turnOnHighlightTooltip(core),
    blockTooltipOnPage: () => addCurrentPageToTooltipBlocklist(core),
    /**
     * The actions on what is selected now, or on the target of a press that
     * had to wait. The person can select something else in the meantime.
     */
    on: (target: TooltipTarget | null) => {
      const ctx: HighlightingTooltipCore = target
        ? {
            ...core,
            getState: () => ({ ...core.getState(), ...target.state }),
          }
        : core;
      const range = target?.range ?? undefined;
      const createHighlight = (props: CreateHighlightProps) =>
        createTooltipHighlightEffect(
          { ...ctx, recordHighlight: undo.recordHighlight },
          { ...props, range: props.range ?? range },
        );
      const selectColor = (colorId: number) =>
        selectHighlightColor(
          { ...ctx, createHighlightEffect: createHighlight },
          colorId,
        );
      return {
        createHighlight,
        askAI: (params: AskAIParams) =>
          askAIAboutSelectionEffect(ctx, {
            ...params,
            range: params.range ?? range,
          }),
        deleteHighlight: () => deleteClickedHighlight(ctx),
        selectColor,
        selectColorByIndex: (colorIndex: number) =>
          selectHighlightColorByIndex(
            { deps: ctx.deps, selectColor },
            colorIndex,
          ),
        openSearch: () => openSidebarSearch(ctx, target),
      };
    },
  };
}

export type TooltipActions = ReturnType<typeof createTooltipActions>;
export type TargetedTooltipActions = ReturnType<TooltipActions["on"]>;
