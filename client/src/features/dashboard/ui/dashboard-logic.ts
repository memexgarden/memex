import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  DashboardRoute,
  ExtUIContextType,
} from "@/features/core/live/ui/types";
import type { DashboardViewType } from "../utils/get-dashboard-view-state";
import type { NotesListSourceContext } from "@/features/notes-list/types";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import { getRootContentEntityIdForNotesOpen } from "../utils/notes-root-content-entity";
import type {
  DashboardNotesRequest,
  DashboardSelectorNotesRequest,
} from "../utils/event-router";
import { type DashboardStateCachePatch } from "../utils/state-cache";
import {
  isCurrentPage,
  listenForNewPageId,
  moveNotesState,
} from "../utils/notes-of-current-page";
import { uploadDashboardDroppedFiles } from "./dashboard-dropped-files-upload";
import { logOutOfDashboard } from "./dashboard-logout";
import {
  type ColumnType,
  type DashboardInitialActiveSidebarState,
  type PersistedDashboardSurfaceLayoutState,
  clampDashboardLockedSidebarWidth,
} from "../utils/dashboard-persisted-layout";
import {
  type DashboardState,
  getInitialDashboardState,
} from "../utils/dashboard-logic-state";
import {
  type DashboardColumnsInputs,
  DashboardColumnsPlugin,
} from "./dashboard-columns-plugin";
import { DEFAULT_NOTES_EDITOR_ID } from "@/features/notes-list/types";

export type DashboardDependencies = Pick<
  ExtUIContextType,
  "services" | "bgModules" | "storage" | "globalLogic"
>;

export interface DashboardProps extends Omit<
  ExtUIContextType,
  keyof DashboardDependencies | "globalState"
> {
  context?: "dashboard" | "sidebar";
  dashboardViewType?: DashboardViewType;
  initialActiveSidebarState?: DashboardInitialActiveSidebarState;
  initialDashboardSideColumnWidth?: number;
  initialRoute?: DashboardRoute;
  /** The ID of the signed-in user. */
  currentUserId?: string;
  columns: DashboardColumnsInputs;
}

export class DashboardLogic extends Logic<
  DashboardDependencies & { initialInputs: DashboardProps },
  DashboardState,
  never,
  { columns: DashboardColumnsPlugin }
> {
  private activeImageUploadCount = 0;
  private hasStarted = false;

  constructor(deps: DashboardDependencies & { initialInputs: DashboardProps }) {
    super({
      deps,
      initialState: getInitialDashboardState(deps.initialInputs),
      plugins: {
        columns: () =>
          new DashboardColumnsPlugin({
            startInputs: deps.initialInputs.columns,
            getInputs: () => this.currentInputs.columns,
            dashboard: {
              getState: () => this.state,
              setShowNotes: (show) => this.setShowNotes(show),
              setShowSettings: (show) => this.setShowSettings(show),
              setShowAIChat: (show) => this.setShowAIChat(show),
              setActiveRoute: (route) => this.setActiveRoute(route),
              setAIChatWidth: (width) => this.setAIChatWidth(width),
              closeActiveSidebar: () => this.closeActiveSidebar(),
              openActiveSidebarOverlay: () => this.openActiveSidebarOverlay(),
              persistRouteState: (state) =>
                this.persistDashboardRouteState(state),
              persistSurfaceLayout: (state) =>
                this.persistDashboardSurfaceLayout(state),
            },
          }),
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    // A route can already open while the columns start.
    if (this.hasStarted) {
      this.setState({ showAIChat: this.state.activeRoute === "agent-chat" });
    }
    this.hasStarted = true;
    if (this.currentInputs.context === "sidebar")
      this.registerCleanup(
        listenForNewPageId(this.deps.globalLogic, (from, to) =>
          this.setState(moveNotesState(this.state, from, to)),
        ),
      );
  }

  protected onInputsChange(previous: DashboardProps): void {
    this.plugins.columns.handleInputsChange(previous.columns);
  }

  private persistDashboardStateCachePatch(patch: DashboardStateCachePatch) {
    if (this.currentInputs.context === "sidebar") {
      return;
    }

    const userId = this.deps.globalLogic.state.user?.id;
    void runBoundaryEffect(
      Effect.tryPromise(() =>
        this.deps.bgModules.dashboard.persistStateCachePatch(patch, userId),
      ).pipe(Effect.ignore),
    );
  }

  setAIChatWidth = (width: number) => {
    this.setState({ aiChatWidth: width });
  };

  setActiveSidebarWidth = (width: number) => {
    this.setState({
      activeSidebarWidth: clampDashboardLockedSidebarWidth(width),
    });
  };

  persistActiveSidebarWidth = (width: number) => {
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        width: clampDashboardLockedSidebarWidth(width),
      },
    });
  };

  persistDashboardSurfaceLayout = (
    state: PersistedDashboardSurfaceLayoutState,
  ) => {
    const openRoutes =
      state.secondaryColumn == null
        ? [state.focusedColumn]
        : [state.primaryColumn, state.secondaryColumn];
    this.persistDashboardStateCachePatch({
      routes: {
        openRoutes,
        focusedRoute: state.focusedColumn,
        sideColumnWidthPercent: state.sideColumnWidthPercent,
      },
    });
  };

  persistDashboardRouteState = (state: {
    openRoutes: DashboardRoute[];
    focusedRoute: DashboardRoute;
    sideColumnWidthPercent?: number | null;
  }) => {
    this.persistDashboardStateCachePatch({
      routes: {
        openRoutes: state.openRoutes,
        focusedRoute: state.focusedRoute,
        sideColumnWidthPercent: state.sideColumnWidthPercent ?? null,
      },
    });
  };

  toggleAIChat = () => {
    const nextShowAIChat = !this.state.showAIChat;
    this.setState({ showAIChat: nextShowAIChat });
    this.deps.bgModules.settings.setLocalSetting("showAIChat", nextShowAIChat);
  };

  setShowAIChat = (showAIChat: boolean) => {
    if (this.state.showAIChat === showAIChat) {
      return;
    }

    this.setState({ showAIChat });
    this.deps.bgModules.settings.setLocalSetting("showAIChat", showAIChat);
  };

  previewActiveSidebarOverlay = () => {
    if (this.state.activeSidebarIsOpen) {
      return;
    }

    this.setState({
      activeSidebarIsOpen: true,
      activeSidebarMode: "overlay",
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
  };

  openActiveSidebarOverlay = () => {
    this.setState({
      activeSidebarIsOpen: true,
      activeSidebarMode: "overlay",
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
  };

  toggleActiveSidebarLocked = () => {
    if (
      this.state.activeSidebarIsOpen &&
      this.state.activeSidebarMode === "locked"
    ) {
      this.setState({
        activeSidebarIsOpen: false,
        activeSidebarShouldAnimate: true,
      });
      this.persistDashboardStateCachePatch({
        activeSidebar: {
          isOpen: false,
          mode: "locked",
        },
      });
      return;
    }

    this.setState({
      activeSidebarIsOpen: true,
      activeSidebarMode: "locked",
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        isOpen: true,
        mode: "locked",
      },
    });
  };

  toggleActiveSidebarInCurrentMode = () => {
    const nextIsOpen = !this.state.activeSidebarIsOpen;
    const mode = this.state.activeSidebarMode;
    this.setState({
      activeSidebarIsOpen: nextIsOpen,
      activeSidebarPointerHasEnteredOverlay: nextIsOpen
        ? this.state.activeSidebarPointerHasEnteredOverlay
        : false,
      activeSidebarShouldAnimate: true,
    });
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        isOpen: nextIsOpen,
        mode,
      },
    });
  };

  openActiveSidebarInCurrentMode = () => {
    if (this.state.activeSidebarIsOpen) {
      return;
    }

    const mode = this.state.activeSidebarMode;
    this.setState({
      activeSidebarIsOpen: true,
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        isOpen: true,
        mode,
      },
    });
  };

  toggleActiveSidebarMode = () => {
    const mode =
      this.state.activeSidebarMode === "overlay" ? "locked" : "overlay";

    this.setState({
      activeSidebarIsOpen: true,
      activeSidebarMode: mode,
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        isOpen: true,
        mode,
      },
    });
  };

  toggleActiveSidebarFromActionBar = () => {
    if (
      this.state.activeSidebarIsOpen &&
      this.state.activeSidebarMode === "overlay"
    ) {
      this.toggleActiveSidebarLocked();
      return;
    }

    this.toggleActiveSidebarInCurrentMode();
  };

  closeActiveSidebar = () => {
    if (!this.state.activeSidebarIsOpen) {
      return;
    }

    this.setState({
      activeSidebarIsOpen: false,
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
    this.persistDashboardStateCachePatch({
      activeSidebar: {
        isOpen: false,
        mode: this.state.activeSidebarMode,
      },
    });
  };

  hideActiveSidebar = () => {
    if (!this.state.activeSidebarIsOpen) {
      return;
    }

    this.setState({
      activeSidebarIsOpen: false,
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: false,
    });
  };

  markActiveSidebarPointerEntered = () => {
    if (
      !this.state.activeSidebarIsOpen ||
      this.state.activeSidebarMode !== "overlay" ||
      this.state.activeSidebarPointerHasEnteredOverlay
    ) {
      return;
    }

    this.setState({
      activeSidebarPointerHasEnteredOverlay: true,
      activeSidebarShouldAnimate: true,
    });
  };

  closeActiveSidebarOverlayPreview = () => {
    if (
      !this.state.activeSidebarIsOpen ||
      this.state.activeSidebarMode !== "overlay" ||
      !this.state.activeSidebarPointerHasEnteredOverlay
    ) {
      return;
    }

    this.setState({
      activeSidebarIsOpen: false,
      activeSidebarPointerHasEnteredOverlay: false,
      activeSidebarShouldAnimate: true,
    });
  };

  handleSwap = () => {
    this.setState({
      columnOrder: [this.state.columnOrder[1], this.state.columnOrder[0]],
    });
  };

  onDragStart = (type: ColumnType) => {
    this.setState({ draggedType: type });
  };

  onDrop = (type: ColumnType) => {
    if (this.state.draggedType && this.state.draggedType !== type) {
      this.handleSwap();
    }
    this.setState({ draggedType: null });
  };

  setFileDragActive = (isFileDragActive: boolean) => {
    if (this.state.isFileDragActive === isFileDragActive) {
      return;
    }

    this.setState({ isFileDragActive });
  };

  setActiveRoute = (activeRoute: DashboardRoute) => {
    if (this.state.activeRoute === activeRoute) {
      return;
    }

    this.setState({ activeRoute });
  };

  private syncPendingImageUploads() {
    this.setState({
      pendingImageUploads: this.activeImageUploadCount,
    });
  }

  private addActiveImageUploads = (count: number) => {
    this.activeImageUploadCount += count;
    this.syncPendingImageUploads();
  };

  private removeActiveImageUploads = (count: number) => {
    this.activeImageUploadCount = Math.max(
      0,
      this.activeImageUploadCount - count,
    );
    this.syncPendingImageUploads();
  };

  uploadDroppedFiles = (files: FileList | File[], expectedUserId?: string) =>
    runBoundaryEffect(
      uploadDashboardDroppedFiles(
        {
          bgModules: this.deps.bgModules,
          globalLogic: this.deps.globalLogic,
          getEvents: () => this.currentInputs.events,
          addActiveImageUploads: this.addActiveImageUploads,
          removeActiveImageUploads: this.removeActiveImageUploads,
        },
        files,
        expectedUserId,
      ),
    );

  setShowNotes = (showNotes: boolean) => {
    this.setState({
      showNotes,
      showSettings: false,
      activeRoute: showNotes ? "notes" : this.state.activeRoute,
      selectedContentId: showNotes ? this.state.selectedContentId : undefined,
      notesContentStack: showNotes ? this.state.notesContentStack : [],
      notesSourceContextByContentEntityId: showNotes
        ? this.state.notesSourceContextByContentEntityId
        : {},
      notesForceLoadRequestKeyByContentEntityId: showNotes
        ? this.state.notesForceLoadRequestKeyByContentEntityId
        : {},
      initialEditNoteId: showNotes ? this.state.initialEditNoteId : undefined,
      initialNotesSidebarSection: showNotes
        ? this.state.initialNotesSidebarSection
        : undefined,
    });
  };

  /** The sidebar keeps no ID of the open page, because that ID can change. */
  private getOwnNotesId = (id: string | undefined): string | undefined =>
    id != null &&
    this.currentInputs.context === "sidebar" &&
    isCurrentPage(this.deps.globalLogic.state, id)
      ? undefined
      : id;

  showNotesForDashboardRequest = (request: DashboardNotesRequest) => {
    const { state } = this.deps.globalLogic;
    const page = state.currentContentEntity;
    const requestedId = request.contentEntityId ?? page;
    const rootId =
      requestedId && getRootContentEntityIdForNotesOpen(state, requestedId);
    const isOpeningNestedAnnotation = rootId !== requestedId;
    const ownId = this.getOwnNotesId(requestedId);
    const ownRootId = this.getOwnNotesId(rootId);
    const shownId = ownId ?? page;
    const shownRootId = ownRootId ?? page;

    this.setState({
      showNotes: true,
      showSettings: false,
      activeRoute: "notes",
      selectedContentId: ownId,
      notesContentStack: isOpeningNestedAnnotation
        ? [ownRootId, ownId]
        : ownId
          ? [ownId]
          : [],
      notesSourceContextByContentEntityId:
        request.sourceContext && shownId
          ? {
              ...this.state.notesSourceContextByContentEntityId,
              [shownId]: request.sourceContext,
            }
          : this.state.notesSourceContextByContentEntityId,
      notesForceLoadRequestKeyByContentEntityId:
        isOpeningNestedAnnotation && shownRootId
          ? this.incrementNotesForceLoadRequestKey(shownRootId)
          : this.state.notesForceLoadRequestKeyByContentEntityId,
      initialEditNoteId: request.initialEditNoteId,
      initialNotesSidebarSection: request.initialSidebarSection,
    });
  };

  openNestedNotes = (
    contentEntityId: string,
    sourceContext?: NotesListSourceContext,
  ) => {
    const currentStack =
      this.currentInputs.context === "sidebar" &&
      !this.state.notesContentStack.length
        ? [undefined]
        : this.state.notesContentStack;
    const nextStack =
      currentStack[currentStack.length - 1] === contentEntityId
        ? currentStack
        : [...currentStack, contentEntityId];

    this.setState({
      showNotes: true,
      showSettings: false,
      activeRoute: "notes",
      selectedContentId: contentEntityId,
      notesContentStack: nextStack,
      notesSourceContextByContentEntityId: {
        ...this.state.notesSourceContextByContentEntityId,
        ...(sourceContext ? { [contentEntityId]: sourceContext } : {}),
      },
      initialEditNoteId: undefined,
      initialNotesSidebarSection: undefined,
    });
  };

  updateNotesSourceContext = (
    contentEntityId: string,
    sourceContext?: NotesListSourceContext,
  ) => {
    const nextSourceContexts = {
      ...this.state.notesSourceContextByContentEntityId,
    };
    if (sourceContext == null) {
      delete nextSourceContexts[contentEntityId];
    } else {
      nextSourceContexts[contentEntityId] = sourceContext;
    }

    this.setState({
      notesSourceContextByContentEntityId: nextSourceContexts,
    });
  };

  getNotesContentStack = () => this.state.notesContentStack;

  /** Keeps the notes on a page that the tab left. */
  stayOnNotesOf = (contentId: string): void =>
    this.setState({
      selectedContentId: contentId,
      notesContentStack: [contentId],
    });

  /** Shows the notes of the open page again, whichever page that is. */
  showNotesOfPage = (): void =>
    this.setState({
      selectedContentId: undefined,
      notesContentStack: [],
      initialEditNoteId: undefined,
      initialNotesSidebarSection: undefined,
    });

  navigateBackFromNotes = () => {
    if (this.state.notesContentStack.length > 1) {
      const nextStack = this.state.notesContentStack.slice(0, -1);
      this.setState({
        selectedContentId: nextStack[nextStack.length - 1],
        notesContentStack: nextStack,
        initialEditNoteId: undefined,
      });
      return;
    }

    this.setShowNotes(false);
  };

  isNotesEditorDirty = (): boolean => {
    const editors = this.deps.globalLogic.getEditorRefs();
    return Object.entries(editors).some(([id, ref]) => {
      if (!ref || !id.startsWith("notes-list-")) {
        return false;
      }
      if (id === DEFAULT_NOTES_EDITOR_ID) {
        return !ref.isEmpty();
      }
      return ref.isEditable();
    });
  };

  handleNotesRouteBack = (params: { openSearch: () => void }) => {
    if (this.isNotesEditorDirty()) {
      return;
    }

    if (this.state.notesContentStack.length > 1) {
      this.navigateBackFromNotes();
      return;
    }

    params.openSearch();
  };

  private incrementNotesForceLoadRequestKey = (
    contentEntityId: string,
  ): Record<string, number> => {
    return {
      ...this.state.notesForceLoadRequestKeyByContentEntityId,
      [contentEntityId]:
        (this.state.notesForceLoadRequestKeyByContentEntityId[
          contentEntityId
        ] ?? 0) + 1,
    };
  };

  setShowSettings = (
    showSettings: boolean,
    options?: { preserveNotes?: boolean; preserveActiveRoute?: boolean },
  ) => {
    this.setState({
      showSettings,
      showNotes: options?.preserveNotes === true ? this.state.showNotes : false,
      activeRoute:
        showSettings && options?.preserveActiveRoute !== true
          ? "settings"
          : this.state.activeRoute,
    });
  };

  private getAnnotationIdsForSelector = (selectorId: string): string[] => {
    return (
      this.deps.globalLogic?.plugins.highlightAnchoring
        .findAnnotationsBySelectorId(selectorId)
        .map((annotation) => annotation.id) ?? []
    );
  };

  viewNoteForSelector = (request: DashboardSelectorNotesRequest) => {
    const annotationId = this.getAnnotationIdsForSelector(
      request.selectorId,
    )[0];
    if (annotationId == null) {
      return;
    }

    this.showNotesForDashboardRequest({
      contentEntityId: annotationId,
    });
  };

  deleteNotesForSelector = (
    request: DashboardSelectorNotesRequest,
  ): Promise<void> => {
    const globalLogicWithDelete = this.deps
      .globalLogic as typeof this.deps.globalLogic & {
      deleteAnnotation?: (id: AnnotationEntity["id"]) => Promise<void>;
    };

    return runBoundaryEffect(
      Effect.forEach(
        this.getAnnotationIdsForSelector(request.selectorId),
        (annotationId) =>
          Effect.tryPromise({
            try: async () =>
              globalLogicWithDelete.deleteAnnotation?.(annotationId),
            catch: (error) => error,
          }),
        { discard: true },
      ),
    );
  };

  logout = (): Promise<void> => {
    const { signal } = this;
    return this.executeTask("logout", () =>
      logOutOfDashboard({
        ...this.deps,
        signal,
        retry: () => void this.logout(),
      }),
    );
  };
}
