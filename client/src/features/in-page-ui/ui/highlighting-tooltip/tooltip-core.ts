import type { Effect } from "effect";
import type {
  LogicInputs,
  TaskName,
} from "@app/common/features/core/logic/logic";
import type {
  BaseGlobalUILogicType,
  ExtUIContextType,
  ExtUIEvent,
} from "@/features/core/live/ui/types";
import type { HighlightingTooltipLogicState } from "./floating-style-types";
import type { SidebarRuntimeRenderMode } from "../sidebar-runtime/types";
import type { PressOrigin } from "./selection-toolbar-types";

interface HighlightingTooltipLogicDependencies extends ExtUIContextType<BaseGlobalUILogicType> {
  sendMessageButtonResetTimeout?: number;
  sayHelloFakeTimeout?: number;
  ownerDocument?: Document;
  ownerWindow?: Window;
  portalRoot?: HTMLElement;
  /** Loads the menus and hints of the toolbar. */
  loadParts?(): Promise<unknown>;
  /** False until the sidebar of this host listens. Undefined without one. */
  isSidebarReady?: boolean;
  renderMode?: SidebarRuntimeRenderMode;
  /** The tooltip follows the page and its events from now on. */
  onListening?(): void;
  onToolbarShown?(): number | null;
}

/** The deps that the HighlightingTooltipLogic receives. */
export type HighlightingTooltipDeps = Pick<
  HighlightingTooltipLogicDependencies,
  "services" | "globalLogic" | "bgModules" | "storage"
> & {
  initialInputs: Omit<
    HighlightingTooltipLogicDependencies,
    "services" | "globalLogic" | "bgModules" | "storage" | "globalState"
  >;
};

export type AskAISource = "highlight-tooltip" | "context-menu" | "shortcut";

export interface AskAIParams extends PressOrigin {
  source?: AskAISource;
}

/** What the person acted on when they pressed a button or a key. */
export interface TooltipTarget {
  /** The selected text. Null for a clicked highlight or a PDF image. */
  range: Range | null;
  state: Pick<
    HighlightingTooltipLogicState,
    | "selectionRange"
    | "clickedSelectorId"
    | "pendingPdfImageSelectionId"
    | "pendingPdfImageSelectionColor"
  >;
}

/**
 * The parts of the HighlightingTooltipLogic that its modules use. The Logic
 * owns the state, the signals and the inputs; each module picks only the parts
 * it calls.
 */
export interface HighlightingTooltipCore {
  readonly deps: HighlightingTooltipDeps;
  getState(): Readonly<HighlightingTooltipLogicState>;
  setState(updates: Partial<HighlightingTooltipLogicState>): void;
  /** The signal of the current run. A restart replaces it. */
  getSignal(): AbortSignal;
  /** The signal of the current connection. A disconnect aborts it. */
  getConnectionSignal(): AbortSignal;
  getInputs(): LogicInputs<HighlightingTooltipDeps>;
  /** Holds an event for the sidebar until the sidebar listens. */
  emitToSidebar(event: ExtUIEvent): void;
  /**
   * Rule W: a write that waited for its code finishes also after the tooltip
   * closed, when the Logic starts no task. It reports its own failure.
   */
  executeTask<E>(
    name: TaskName<HighlightingTooltipLogicState>,
    task: () => Promise<void> | Effect.Effect<void, E>,
  ): Promise<unknown>;
  /** Runs beside the writes of other highlights, which can wait together. */
  saveHighlight<E>(
    selectorId: string,
    work: () => Promise<void> | Effect.Effect<void, E>,
  ): Promise<unknown>;
  getOwnerDocument(): Document;
  getOwnerWindow(): Window["window"];
}
