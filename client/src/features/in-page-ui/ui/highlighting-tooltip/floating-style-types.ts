import type { TaskState } from "@app/common/features/core/logic/logic";
import type {
  SelectionToolbarAction,
  SelectionToolbarKind,
} from "./selection-toolbar-types";

export type TooltipPlacementDirection = "top" | "bottom";

export interface ClosingTooltipSnapshot {
  style: FloatingTooltipStyle;
  placement: TooltipPlacementDirection;
  kind: SelectionToolbarKind;
  canDelete: boolean;
  color: string | undefined;
  loadError: string | null;
}

export interface FloatingTooltipStyle {
  position?: "fixed" | "absolute" | "relative" | "static" | "sticky";
  left?: number | string;
  top?: number | string;
  bottom?: number | string;
  transform?: string;
  maxWidth?: number | string;
}

export interface HighlightHistoryItem {
  noteId: string;
  selectorId: string;
  timestamp: number;
}

export interface HighlightingTooltipLogicState {
  reply: string;
  message: string;
  messageSendState: TaskState;
  copySelectionState: TaskState;
  copySelectionError: string | null;
  loadSystemTooltipState: TaskState;
  loadSystemTooltipError: string | null;
  enableTooltipState: TaskState;
  enableTooltipError: string | null;
  blockTooltipState: TaskState;
  blockTooltipError: string | null;
  deletePendingHighlightsState: TaskState;
  deletePendingHighlightsError: string | null;
  flushPendingHighlightsState: TaskState;
  flushPendingHighlightsError: string | null;
  isOpen: boolean;
  selectionRange: Range | null;
  isDisabledForSession: boolean;
  isColorPickerOpen: boolean;
  isUndoTooltipVisible: boolean;
  pendingDeletes: HighlightHistoryItem[];
  undoCountdown: number;
  clickedSelectorId: string | null;
  canDeleteClickedSelector: boolean;
  pendingPdfImageSelectionId: string | null;
  pendingPdfImageSelectionColor: number | null;
  isAutoHighlightActive: boolean;
  isMoreMenuOpen: boolean;
  systemTooltipEnabled?: boolean;
  moreButtonElement: HTMLButtonElement | null;
  colorButtonElement: HTMLButtonElement | null;
  /** The menus, the hints and the actions of the toolbar loaded. */
  areToolsLoaded: boolean;
  toolsError: string | null;
  areHintsShown: boolean;
  /** The actions that were pressed and wait for what they need. */
  waitingActions: SelectionToolbarAction[];
  showOnlyMyNotes: boolean;
  tooltipFloatingStyles: FloatingTooltipStyle;
  tooltipPlacement: TooltipPlacementDirection;
  skipToolbarEnterAnimation: boolean;
  closingTooltip: ClosingTooltipSnapshot | null;
  pdfTooltipStyles: FloatingTooltipStyle | null;
  undoTooltipFloatingStyles: FloatingTooltipStyle;
  tooltipPageUrl: string;
}
