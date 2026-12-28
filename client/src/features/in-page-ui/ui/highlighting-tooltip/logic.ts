import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import type { HighlightingTooltipLogicState } from "./floating-style-types";
export type { HighlightingTooltipLogicState } from "./floating-style-types";
import { KeyedSavesPlugin } from "@/features/core/logic/keyed-saves-plugin";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  createMobileHotkeyDiagnosticRuntimeId,
  postMobileHotkeyDiagnostic,
} from "@/features/core/utils/mobile-hotkey-diagnostics";
import {
  registerHighlightingTooltipShortcutConsumer,
  unregisterHighlightingTooltipShortcutConsumer,
  getHighlightingTooltipShortcutConsumer,
} from "./shortcut-consumers";
import type {
  AskAIParams,
  HighlightingTooltipCore,
  HighlightingTooltipDeps,
} from "./tooltip-core";
import { createTooltipPositioning } from "./tooltip-positioning";
import type { CreateHighlightProps } from "./highlight-creation";
import type {
  EarlyToolbarPress,
  PressOrigin,
  SelectionToolbarAction,
  SelectionToolbarPress,
} from "./selection-toolbar-types";
import { createToolbarFontPreload } from "./toolbar-font-preload";
import { createTooltipLoader } from "./tooltip-loader";
import { getDefaultHighlightColor } from "../../utils/highlight-tooltip-settings";
import { bindTooltipDocumentListeners } from "./tooltip-document-listeners";
import { createInitialTooltipState } from "./tooltip-initial-state";
import { createTooltipShortcuts } from "./tooltip-shortcuts";
import {
  createTooltipSelectionEvents,
  type PdfImageSelectionEvent,
} from "./tooltip-selection-events";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import { createTooltipVisibility } from "./tooltip-visibility";
import { watchWaitingSelection } from "./tooltip-waiting-selection";

export class HighlightingTooltipLogic extends Logic<
  HighlightingTooltipDeps,
  HighlightingTooltipLogicState,
  never,
  { saves: KeyedSavesPlugin }
> {
  private readonly core: HighlightingTooltipCore = {
    deps: this.deps,
    getState: () => this.state,
    setState: (updates) => {
      this.setState(updates);
      this.loader.recheck();
    },
    getSignal: () => this.signal,
    getConnectionSignal: () => this.connectionSignal,
    getInputs: () => this.currentInputs,
    emitToSidebar: (event) => this.loader.emitToSidebar(event),
    executeTask: (name, task) =>
      this.signal.aborted
        ? this.plugins.saves.save(name, task)
        : this.executeTask(name, task),
    saveHighlight: (selectorId, work) =>
      this.plugins.saves.save(selectorId, work),
    getOwnerDocument: () => this.getOwnerDocument(),
    getOwnerWindow: () => this.getOwnerWindow(),
  };
  private readonly positioning = createTooltipPositioning(this.core);
  private readonly visibility = createTooltipVisibility(this.core);
  private readonly loader = createTooltipLoader({
    ...this.core,
    getTooltipContainer: this.positioning.getTooltipContainer,
    createActions: (createTooltipActions) =>
      createTooltipActions({
        ...this.core,
        resetTooltipState: () => this.visibility.resetTooltipState(),
      }),
  });
  private readonly selectionEvents = createTooltipSelectionEvents({
    ...this.core,
    getTooltipContainer: this.positioning.getTooltipContainer,
    setTooltipState: this.positioning.setTooltipState,
    dismissTooltip: () => this.dismissTooltip(),
    takeClosedByEscape: this.visibility.takeClosedByEscape,
    clearClickedHighlightSelection:
      this.visibility.clearClickedHighlightSelection,
    clearPendingPdfImageSelection:
      this.visibility.clearPendingPdfImageSelection,
    createHighlightEffect: (props) => this.createHighlightEffect(props),
  });
  private readonly shortcuts = createTooltipShortcuts({
    ...this.core,
    getDiagnosticRuntimeId: () => this.diagnosticRuntimeId,
    toggleTooltipSettingEffect: () =>
      this.loader
        .run({}, (_, all) => all.toggleTooltipSetting())
        .pipe(Effect.ignore),
    closeTooltip: (shiftKey) => this.closeTooltip(shiftKey),
    closeTooltipByEscape: () => this.closeTooltipByEscape(),
    deleteHighlight: () => this.deleteHighlight(),
    hasUndoHistory: () => this.loader.getActions()?.undo.hasHistory() ?? false,
    handleUndo: () => this.handleUndo(),
    handleRedo: () => this.handleRedo(),
    selectColorByIndex: (colorIndex) =>
      this.runPromiseAction({ parts: ["page"] }, (actions) =>
        actions.selectColorByIndex(colorIndex),
      ),
    createHighlightEffect: (props) => this.createHighlightEffect(props),
    askAIEffect: (params) => this.askAIEffect(params),
    openSearchWithSelection: () => void this.openSearchWithSelection(),
  });
  private readonly fontPreload = createToolbarFontPreload();
  private diagnosticRuntimeId = "";
  private unsubscribe: (() => void) | null = null;
  private isInitialized = false;
  private requestOwnerSignal = this.signal;
  private connectionRequest = new LatestRequest(this.signal);
  private connectionSignal = this.signal;
  private removeOwnerDocumentListeners: (() => void) | null = null;
  private waitingSelection: ReturnType<typeof watchWaitingSelection> | null =
    null;

  private getOwnerDocument(): Document {
    return this.currentInputs.ownerDocument ?? document;
  }

  private getOwnerWindow(): Window["window"] {
    return (
      this.currentInputs.ownerWindow?.window ??
      this.getOwnerDocument().defaultView ??
      window
    );
  }

  hasShortcutSelection = (): boolean =>
    this.state.pendingPdfImageSelectionId != null ||
    getLiveTextSelectionRange(this.getOwnerWindow()) != null;

  isShortcutDocumentFocused = (): boolean => this.getOwnerDocument().hasFocus();

  isTopLevelShortcutDocument = (): boolean =>
    this.getOwnerDocument() === document;

  constructor(deps: HighlightingTooltipDeps) {
    super({
      deps,
      initialState: createInitialTooltipState(),
      plugins: { saves: ({ services }) => new KeyedSavesPlugin({ services }) },
    });
  }

  protected async onInitialize() {
    if (!this.diagnosticRuntimeId) {
      this.diagnosticRuntimeId = createMobileHotkeyDiagnosticRuntimeId(
        "highlighting-tooltip",
      );
      this.setState({
        tooltipPageUrl:
          typeof window !== "undefined" ? window.location.href : "",
      });
    }

    const signal = this.signal;
    if (signal !== this.requestOwnerSignal) {
      this.requestOwnerSignal = signal;
      this.connectionRequest = new LatestRequest(signal);
      this.positioning.renewRequests(signal);
      this.selectionEvents.renewRequest(signal);
    }

    this.connect();
  }

  connect = (): void => {
    postMobileHotkeyDiagnostic({
      stage: "tooltip-initialize-called",
      runtimeId: this.diagnosticRuntimeId,
      details: { wasInitialized: this.isInitialized },
    });
    if (this.signal.aborted || this.isInitialized) {
      return;
    }
    this.isInitialized = true;
    // The close of the tooltip deleted the pending highlights, but a closed
    // Logic keeps its state.
    this.setState({
      isUndoTooltipVisible: false,
      pendingDeletes: [],
      undoCountdown: 0,
    });
    this.connectionSignal = this.connectionRequest.start();

    registerHighlightingTooltipShortcutConsumer(
      this.currentInputs.events,
      this,
    );
    this.unsubscribe = this.listen(
      this.currentInputs.events,
      this.handleContentScriptEvent,
    );
    postMobileHotkeyDiagnostic({
      stage: "tooltip-initialized",
      runtimeId: this.diagnosticRuntimeId,
    });

    this.bindOwnerDocumentListeners();
    this.restartPositioning();
    this.loader.connect();
    this.waitingSelection = watchWaitingSelection(this.core, () =>
      this.handleSelection(),
    );
    this.currentInputs.onListening?.();
  };

  protected async onCleanup() {
    this.disconnect();
  }

  disconnect = (): void => {
    postMobileHotkeyDiagnostic({
      stage: "tooltip-cleanup-called",
      runtimeId: this.diagnosticRuntimeId,
      details: { wasInitialized: this.isInitialized },
    });
    if (!this.isInitialized) {
      return;
    }
    this.isInitialized = false;
    this.connectionRequest.cancel();
    this.positioning.cancelRequests();
    this.selectionEvents.cancelRequest();

    this.unsubscribe?.();
    this.unsubscribe = null;
    this.waitingSelection?.stop();
    this.waitingSelection = null;
    unregisterHighlightingTooltipShortcutConsumer(
      this.currentInputs.events,
      this,
    );

    const undo = this.loader.getActions()?.undo;
    if (this.state.pendingDeletes.length > 0) {
      void undo?.flushPendingDeletes();
    }

    postMobileHotkeyDiagnostic({
      stage: "tooltip-cleaned-up",
      runtimeId: this.diagnosticRuntimeId,
    });
    this.removeOwnerDocumentListeners?.();
    this.removeOwnerDocumentListeners = null;
    undo?.clearUndoTimers();
    this.positioning.stop();
    // The presses that need the sidebar end here.
    this.loader.recheck();
  };

  setTooltipContainerRef = (element: HTMLElement | null) => {
    const { loader } = this;
    this.positioning.setTooltipContainer(element, loader.handleToolbarShown);
    if (!element) loader.showHintsWhenIdle();
  };

  setUndoTooltipContainerRef = (element: HTMLElement | null) =>
    this.positioning.setUndoTooltipContainer(element);

  setMoreButtonRef = (element: HTMLButtonElement | null) => {
    if (this.state.moreButtonElement !== element) {
      this.setState({ moreButtonElement: element });
    }
  };

  setColorButtonRef = (element: HTMLButtonElement | null) => {
    if (this.state.colorButtonElement !== element) {
      this.setState({ colorButtonElement: element });
    }
  };

  handleToolbarLeft = (event: {
    currentTarget: Element;
    relatedTarget: EventTarget | null;
  }) => {
    const { currentTarget, relatedTarget } = event;
    if (relatedTarget instanceof Node && currentTarget.contains(relatedTarget))
      return;
    this.loader.showHintsWhenIdle();
  };

  retryLoad = () => this.loader.retry();

  protected onInputsChange(previous: { ownerDocument?: Document }): void {
    this.loader.recheck();
    if (
      this.isInitialized &&
      (previous.ownerDocument ?? document) !== this.getOwnerDocument()
    ) {
      this.bindOwnerDocumentListeners();
      this.visibility.resetTooltipState();
    }
    this.restartPositioning();
  }

  private bindOwnerDocumentListeners(): void {
    this.removeOwnerDocumentListeners?.();
    this.removeOwnerDocumentListeners = bindTooltipDocumentListeners({
      ownerDocument: this.getOwnerDocument(),
      handleSelectStart: () =>
        void this.fontPreload.start(this.currentInputs.portalRoot),
      handleSelection: (event) => {
        // A form control sends this event too, for the selection inside it.
        if (
          event.type === "selectionchange" &&
          event.target === this.getOwnerDocument()
        ) {
          this.waitingSelection?.handleSelectionChange();
        }
        this.handleSelection(event);
      },
      handleKeyboardShortcut: (event) =>
        this.shortcuts.handleKeyboardShortcut(event),
      handleModifierKeyUp: (event) => this.shortcuts.handleModifierKeyUp(event),
      handlePendingPdfImagePointerDown: (event) =>
        this.selectionEvents.handlePendingPdfImagePointerDown(event),
    });
  }

  private restartPositioning(): void {
    if (!this.isInitialized) {
      return;
    }
    this.positioning.restart();
  }

  toggleAutoHighlightMode = () => this.shortcuts.toggleAutoHighlightMode();

  toggleShowOnlyMyNotes = () => this.shortcuts.toggleShowOnlyMyNotes();

  requestPdfTooltipReposition = () =>
    this.positioning.requestPdfTooltipReposition();

  openMoreMenu = () => {
    this.setState({ isMoreMenuOpen: true });
    this.loadForMenu();
  };

  /** The menu opens at once, or when its code came. */
  private loadForMenu(): void {
    if (this.state.areToolsLoaded) return;
    void runBoundaryEffect(this.loader.loadForMenu());
  }

  closeMoreMenu = () => {
    this.setState({ isMoreMenuOpen: false });
  };

  toggleMoreMenu = () => {
    if (this.state.isMoreMenuOpen) {
      this.closeMoreMenu();
    } else {
      this.openMoreMenu();
    }
  };

  runMoreMenuAction = (action: () => void) => {
    this.closeMoreMenu();
    action();
  };

  enableHighlightTooltip = () =>
    this.runPromiseAction({}, (_, all) => all.turnOnTooltip());

  blockHighlightTooltipOnCurrentPage = () =>
    this.runPromiseAction({}, (_, all) => all.blockTooltipOnPage());

  handleSelection = (event?: MouseEvent | KeyboardEvent | TouchEvent | Event) =>
    this.selectionEvents.handleSelection(event);

  // Without its code there is no highlight to undo yet.
  handleUndo = () => this.loader.getActions()?.undo.handleUndo();

  handleRedo = () => this.loader.getActions()?.undo.handleRedo();

  executeImmediateDelete = () =>
    this.loader.getActions()?.undo.executeImmediateDelete();

  handleContentScriptEvent = (event: ExtUIEvent) => {
    if (event.type === "highlightClicked") {
      void this.handleHighlightClick(event);
    }
    if (event.type === "pdfImageSelectionStarted") {
      this.handlePdfImageSelectionStarted(event);
    }
    if (event.type === "pdfImageSelectionMoved") {
      this.handlePdfImageSelectionMoved(event);
    }
    if (event.type === "pdfImageSelectionDismissed") {
      this.handlePdfImageSelectionDismissed(event);
    }
    if (event.type === "drawingSelectorDragStarted") {
      this.visibility.resetTooltipState();
    }
    if (event.type === "contextMenuAddHighlight") {
      this.handleContextMenuAddHighlight();
    }
    if (event.type === "contextMenuAddNote") {
      this.handleContextMenuAddNote();
    }
    if (event.type === "contextMenuAskAI") {
      this.handleContextMenuAskAI();
    }
    if (event.type === "standbyInputReplayed") {
      const { key } = event;
      if (key.type === "keyup") this.shortcuts.handleModifierKeyUp(key);
      else this.shortcuts.handleKeyboardShortcut(key);
    }
    if (event.type === "standbyToolbarPressed") {
      this.pressToolbarButton(event);
    }
    if (event.type === "standbyToolbarTurnedOff") this.closeTooltip(false);
    if (event.type === "autoHighlightModeToggleRequested") {
      this.toggleAutoHighlightMode();
    }
    if (event.type === "shortcutTriggered") {
      if (
        getHighlightingTooltipShortcutConsumer(this.currentInputs.events) !==
        this
      ) {
        return;
      }
      this.handleShortcutTriggered(event);
    }
    if (event.type === "page_urlChanged") {
      this.visibility.handlePageUrl(event.url);
    }
  };

  handlePdfImageSelectionStarted = (event: PdfImageSelectionEvent) =>
    this.selectionEvents.handlePdfImageSelectionStarted(event);

  handlePdfImageSelectionMoved = (event: PdfImageSelectionEvent) =>
    this.selectionEvents.handlePdfImageSelectionMoved(event);

  handlePdfImageSelectionDismissed = (event: { selectionId: string }) =>
    this.selectionEvents.handlePdfImageSelectionDismissed(event);

  handleHighlightClick = (event: { contentId: string }) =>
    this.selectionEvents.handleHighlightClick(event);

  setMessage = (message: string) => {
    this.setState({ message });
  };

  updateSelection = (
    selection: Selection | null,
    options: { commitAutoHighlight?: boolean } = {},
  ) => this.selectionEvents.updateSelection(selection, options);

  getDefaultColor = (): number =>
    getDefaultHighlightColor(
      this.deps.globalLogic.plugins.settings.state.settings,
    );

  toggleColorPicker = () => {
    const isColorPickerOpen = !this.state.isColorPickerOpen;
    this.setState({ isColorPickerOpen });
    if (isColorPickerOpen) this.loadForMenu();
  };

  closeColorPicker = () => {
    this.setState({ isColorPickerOpen: false });
  };

  closeTooltip = (shiftKey: boolean) => this.visibility.closeTooltip(shiftKey);

  dismissTooltip = () => this.visibility.dismissTooltip();

  closeTooltipByEscape = () => this.visibility.closeTooltipByEscape();

  selectColor = (colorId: number) =>
    this.runPromiseAction({ parts: ["page"] }, (actions) =>
      actions.selectColor(colorId),
    );

  deleteHighlight = () =>
    this.runPromiseAction({ action: "delete" }, (actions) =>
      actions.deleteHighlight(),
    );

  private pressToolbarButton({ press, origin }: EarlyToolbarPress): void {
    const { button } = press;
    if (!this.loader.canBeOwnPress(origin)) return;
    if (button === "color") this.toggleColorPicker();
    else if (button === "more") this.toggleMoreMenu();
    else this.pressToolbarAction(button, press, origin);
  }

  pressToolbarAction = (
    action: SelectionToolbarAction,
    { shiftKey }: SelectionToolbarPress,
    origin?: PressOrigin,
  ): void => {
    if (action === "delete") {
      void this.deleteHighlight();
      return;
    }
    if (action === "ask") {
      void this.askAI({ source: "highlight-tooltip", ...origin });
      return;
    }
    const isPdfImage = this.state.pendingPdfImageSelectionId != null;
    const props: CreateHighlightProps =
      action === "note"
        ? { ...origin, openEditor: !shiftKey, addToActiveEditor: shiftKey }
        : { ...origin, addToActiveEditor: !isPdfImage && shiftKey };
    void this.createHighlight(props);
  };

  openSettings = () => {
    this.closeColorPicker();
    this.core.emitToSidebar({
      type: "sidebarOpen",
      tab: "settings",
      settingsSearchQuery: "Highlight Colors",
    });
  };

  /** An editor in the sidebar takes the reference of a note. */
  private createHighlightEffect(
    props: CreateHighlightProps,
  ): Effect.Effect<void, unknown> {
    const needsEditor = props.openEditor || props.addToActiveEditor;
    return this.loader.run(
      {
        action: needsEditor ? "note" : "highlight",
        parts: needsEditor ? ["page", "sidebar"] : ["page"],
        origin: props,
      },
      (actions) => actions.createHighlight(props),
    );
  }

  private askAIEffect(params: AskAIParams): Effect.Effect<void> {
    const parts = ["page", "sidebar"] as const;
    return this.loader
      .run({ action: "ask", parts, origin: params }, (actions) =>
        actions.askAI(params),
      )
      .pipe(Effect.ignore);
  }

  /** For the actions that return a Promise, which handle their own failures. */
  private runPromiseAction(
    needs: Parameters<typeof this.loader.run>[0],
    run: (
      ...args: Parameters<Parameters<typeof this.loader.run>[1]>
    ) => Promise<void>,
  ): Promise<void> {
    return runBoundaryEffect(
      this.loader.run(needs, (...args) =>
        Effect.tryPromise({ try: () => run(...args), catch: (error) => error }),
      ),
    );
  }

  createHighlight = (props: CreateHighlightProps = {}) =>
    Effect.runPromise(this.createHighlightEffect(props));

  askAI = (params: AskAIParams = {}) =>
    Effect.runPromise(this.askAIEffect(params));

  private hasSelectedRange(): boolean {
    const selection = this.getOwnerWindow().getSelection();
    return !!selection && selection.rangeCount > 0 && !selection.isCollapsed;
  }

  handleContextMenuAddHighlight = async () => {
    if (this.hasSelectedRange()) await this.createHighlight();
  };

  handleContextMenuAddNote = async () => {
    if (this.hasSelectedRange())
      await this.createHighlight({ openEditor: true });
  };

  handleContextMenuAskAI = async () => {
    if (this.hasSelectedRange()) await this.askAI({ source: "context-menu" });
  };

  handleShortcutTriggered = (event: {
    shortcutId: string;
    diagnosticTraceId?: string;
  }) => this.shortcuts.handleShortcutTriggered(event);

  openSearchWithSelection = () =>
    this.runPromiseAction({ parts: ["sidebar"] }, async (actions) =>
      actions.openSearch(),
    );
}
