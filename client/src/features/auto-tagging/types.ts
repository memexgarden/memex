import type { Effect } from "effect";
import type { ComponentType } from "@/features/core/logic/react-types";
import type {
  LogicPluginLifecycle,
  TaskState,
} from "@app/common/features/core/logic/logic";
import type { LogicStateStore } from "@app/common/features/core/logic/use-logic-state";
import type {
  AutoTaggingRuleEntity,
  TagEntity,
} from "@app/common/features/page-interactions/types";

export interface AutoTaggingGlobalLogicPluginState {
  loadState: TaskState;
  loadError: string | null;
  rulesById: Record<string, AutoTaggingRuleEntity>;
}

export type AutoTaggingRuleData = Partial<
  Pick<
    AutoTaggingRuleEntity,
    | "add_tag_ids"
    | "enabled"
    | "text_queries"
    | "ai_prompt"
    | "content_types"
    | "condition_expression"
  >
> & { tag_id?: string };

/** The tag picker that the host gives to the auto tagging overlay. */
export type AutoTaggingTagPickerRenderer = ComponentType<{
  displayContext: "searchFilters";
  noPopout: true;
  autoFocusSearch: true;
  allowAutoTagRuleActions: false;
  surfacePadding: string;
  selectedTagIds: string[];
  tagEntities: Record<string, TagEntity>;
  onSelect: (tag: TagEntity) => void;
  onEscape: () => void;
}>;

export interface AutoTaggingManagerOverlayProps {
  isOpen: boolean;
  inline?: boolean;
  initialCreateRule?: boolean;
  initialRuleId?: string | null;
  initialAddTagId?: string | null;
  renderAsBottomSheet?: boolean;
  portalContainer?: Element | DocumentFragment;
  renderTagPicker: AutoTaggingTagPickerRenderer;
  onClose: () => void;
}

/** The auto tagging plugin of the global UI Logic, as other features use it. */
export interface AutoTaggingGlobalPluginInterface
  extends
    LogicPluginLifecycle,
    LogicStateStore<AutoTaggingGlobalLogicPluginState> {
  readonly rules: AutoTaggingRuleEntity[];
  applyViewerBridgeSnapshot(
    update: Partial<AutoTaggingGlobalLogicPluginState>,
  ): void;
  loadRulesIntoCache(options?: {
    force?: boolean;
  }): Promise<AutoTaggingRuleEntity[]>;
  /**
   * The writes succeed as soon as the server accepted them.
   * `onRefreshFailed` runs when the rules could not be read again after that.
   */
  createRule(
    data: AutoTaggingRuleData,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<string, unknown>;
  updateRule(
    ruleId: string,
    data: AutoTaggingRuleData,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<void, unknown>;
  deleteRule(
    ruleId: string,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<void, unknown>;
}
