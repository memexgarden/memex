import { Effect } from "effect";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import { Logic } from "@app/common/features/core/logic/logic";
import type { ExternalCurrentPage } from "@/features/global-ui-state/types";
import {
  MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
  type MobileSidebarPageContext,
} from "@/features/mobile-browser/types";
import type { PageContent } from "@/features/page-interactions/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { MobileSidebarPageBridge } from "../utils/page-bridge/mobile-sidebar-page-bridge";
import {
  createPageScope,
  createPageScopeFromContext,
  recordNativeSaveChange,
  isInPageScope,
} from "../utils/page-bridge/page-scope";
import type {
  MobileSidebarPageDeps,
  MobileSidebarPageScope,
  MobileSidebarPageState,
  ResolvedMobileSidebarPageScope,
} from "../types";
import {
  readNativeMessage,
  type SidebarCommand,
} from "../utils/native-message";
import {
  buildAskAiEvent,
  buildSidebarCommandEvent,
  openSelectorNotes,
} from "../utils/sidebar-command-events";
import { isLibraryPageUrl } from "./page-entity-helpers";
import { MobileSidebarPanelPlugin } from "./mobile-sidebar-panel-plugin";
import { savePageAndReport, savePageWithHelper } from "./page-save";
import { PageWork } from "./page-work";
import { PendingPageIntents } from "./pending-page-intents";
import { openPagePostEffect, type PagePost, readPagePost } from "./page-post";
import {
  findSavedPage,
  loadAuthoritativePageItems,
  loadPageEntity,
} from "./page-scope-loading";
import {
  cancelPageScopeWaiters,
  requirePageScope,
  settlePageScopeWaiters,
  type PageScopeWaiter,
} from "./page-scope-waiters";

/**
 * The mobile sidebar view: the Memex page the app shows as a panel over or
 * next to the website view. It holds the page scope the app reports, serves
 * the page helper through the scoped bridge, turns the app's commands into
 * sidebar events, and tells the app when to show or hide the panel.
 */
export class MobileSidebarPageLogic extends Logic<
  MobileSidebarPageDeps,
  MobileSidebarPageState,
  never,
  { panel: MobileSidebarPanelPlugin }
> {
  private bridge: MobileSidebarPageBridge | null = null;
  private scope: MobileSidebarPageScope | null = null;
  private pageWork = this.createPageWork();
  /** The last account that signed in; the scope is for this account. */
  private accountId: string | undefined;
  /** Calls waiting for their document's scope to resolve. */
  private readonly scopeWaiters: PageScopeWaiter[] = [];
  /** A just saved page whose notes are not read yet: its calls wait. */
  private unreadScope: ResolvedMobileSidebarPageScope | null = null;
  private pageHelperReadyDocumentKey: string | null = null;
  /** The website view's document the app last reported. */
  private documentKey: string | null = null;
  private latestPageContent: {
    documentKey: string;
    content: PageContent;
  } | null = null;
  private readonly pageIntents = new PendingPageIntents();

  constructor(deps: MobileSidebarPageDeps) {
    super({
      deps,
      initialState: { portalRoot: null, hasFullScreenOverlay: false },
      plugins: {
        panel: ({ context, layout, runtime }) =>
          new MobileSidebarPanelPlugin({
            layout,
            messaging: runtime.messaging,
            overlayStore: context.globalLogic.fullScreenOverlayStore,
          }),
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.pageWork = this.createPageWork();
    const { context, runtime, window: viewWindow } = this.deps;
    const { transport } = runtime;
    // Relayed messages belong to the app's current document; others drop.
    runtime.startTransport(() => this.documentKey);
    const bridge = new MobileSidebarPageBridge({
      transport,
      context,
      scope: {
        getScope: this.getResolvedScope,
        getPageTitle: () => this.scope?.title?.trim() || null,
        isPageHelperReady: () =>
          this.scope != null &&
          this.pageHelperReadyDocumentKey === this.scope.documentKey,
        requireScope: this.requireScope,
        isCurrentScope: (scope) => this.scope === scope,
        onPageSaveSettled: this.refreshPageSavedState,
        onPageReportsSaved: this.refreshPageSavedState,
        onLibraryChange: this.onNativeSaveChange,
        onPageSidebarIntent: this.handlePageSidebarIntent,
        readPagePost: this.readPagePost,
      },
      reportError: this.reportError,
    });
    this.bridge = bridge;
    bridge.start();
    this.registerCleanup(() => {
      bridge.stop();
      runtime.stopTransport();
    });

    context.globalLogic.setExternalCurrentPage(this.buildExternalPage());
    this.registerCleanup(() => {
      context.globalLogic.plugins.pageNoteSources.reader.clear();
      context.globalLogic.setExternalCurrentPage(null);
    });

    this.accountId = context.globalLogic.state.user?.id;
    this.registerCleanup(
      context.globalLogic.subscribe(this.followSignedInAccount),
    );

    const overlayStore = context.globalLogic.fullScreenOverlayStore;
    this.registerCleanup(
      overlayStore.subscribe(() => {
        this.setState({
          hasFullScreenOverlay: overlayStore.getSnapshot() != null,
        });
        this.plugins.panel.sync();
      }),
    );

    viewWindow.addEventListener(
      MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
      this.handleNativeMessage,
    );
    this.registerCleanup(() =>
      viewWindow.removeEventListener(
        MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
        this.handleNativeMessage,
      ),
    );
    this.registerCleanup(() => cancelPageScopeWaiters(this.scopeWaiters));

    // A cleanup can stop the first lookup or the read of the notes, and the
    // app does not report the same page as new after a restart.
    if (this.scope?.pageId === null) this.resolvePageScope(this.scope);
    else if (this.unreadScope) this.loadSavedNotes(this.unreadScope);

    this.plugins.panel.announceReady();
  }

  /** Callback ref of the element the sidebar's sheets render into. */
  setPortalRoot = (element: HTMLElement | null): void => {
    if (this.state.portalRoot !== element) {
      this.setState({ portalRoot: element });
    }
  };

  /** The sidebar reports whether one of its surfaces shows, and its width. */
  handleSidebarPanelChange = (panel: {
    isVisible: boolean;
    widthPx: number;
  }): void => {
    const { panel: panelPlugin } = this.plugins;
    const { becameVisible, isFirstWidth } = panelPlugin.setSurface(panel);
    if (becameVisible) {
      this.refreshPageContent();
    }
    panelPlugin.sync({ force: isFirstWidth });
  };

  private createPageWork(): PageWork {
    return new PageWork({
      signal: this.signal,
      reportError: (error, context) => this.reportError(error, context),
    });
  }

  private reportError = (error: unknown, context: string): void => {
    this.deps.context.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  };

  private handleNativeMessage = (event: Event): void => {
    const message = readNativeMessage((event as CustomEvent<unknown>).detail);
    if (message?.kind === "pageContext") {
      this.applyPageContext(message.context);
    } else if (message?.kind === "nativeSave") {
      this.onNativeSaveChange(message.url);
    } else if (message?.kind === "pageHelperReady") {
      if (message.documentKey === this.scope?.documentKey) {
        this.pageHelperReadyDocumentKey = message.documentKey;
        this.syncPageHelper();
      }
    } else if (message?.kind === "command") {
      this.runCommand(message);
    } else if (message?.kind === "panelClosed") {
      // The app closed the panel itself (hardware Back): the sidebar
      // closes too, and reports that as it does.
      this.deps.context.events.emitDetached({ type: "sidebarClose" });
      this.deps.context.globalLogic.hideFullScreenOverlay();
    }
  };

  // ---- Page scope -------------------------------------------------------

  private getResolvedScope = (): ResolvedMobileSidebarPageScope | null =>
    this.scope?.pageId != null
      ? (this.scope as ResolvedMobileSidebarPageScope)
      : null;

  /**
   * The scope of the document current when a page call came in. A call
   * that arrives while it resolves waits for that same scope; another
   * document or URL fails it, so it never acts on a later page.
   */
  private requireScope = (): Promise<ResolvedMobileSidebarPageScope> =>
    requirePageScope(this.scopeWaiters, this.scope, this.unreadScope);

  private buildExternalPage(): ExternalCurrentPage {
    return {
      url: this.scope?.pageUrl ?? "",
      title: this.scope?.title ?? "",
      getLatestPageContent: () =>
        this.latestPageContent?.documentKey === this.scope?.documentKey
          ? (this.latestPageContent?.content ?? null)
          : null,
      saveCurrentPage: () => this.saveCurrentPage(),
    };
  }

  /**
   * A page context from the app. A new document or URL starts a new page
   * scope; only the title changing keeps it.
   */
  private applyPageContext(context: MobileSidebarPageContext): void {
    const { globalLogic } = this.deps.context;
    const previous = this.scope;
    if (previous?.documentKey !== context.documentKey) {
      this.documentKey = context.documentKey;
      // Calls to the previous document's page helper are not answered.
      this.bridge?.cancelPageHelperCalls();
      this.pageHelperReadyDocumentKey = null;
      this.pageIntents.clear();
    }
    if (
      previous &&
      previous.documentKey === context.documentKey &&
      previous.pageUrl === context.url
    ) {
      const nextTitle = context.title ?? previous.title;
      if (nextTitle !== previous.title) {
        previous.title = nextTitle;
        globalLogic.setExternalCurrentPage(this.buildExternalPage());
        this.bridge?.scheduleStatePush();
      }
      return;
    }

    this.openPageScope(createPageScopeFromContext(context));
  }

  /** The next account gets its own item and notes of the same page. */
  private followSignedInAccount = (): void => {
    const userId = this.deps.context.globalLogic.state.user?.id;
    if (!userId || userId === this.accountId) return;
    const hadAccount = this.accountId !== undefined;
    this.accountId = userId;
    if (hadAccount && this.scope) {
      this.openPageScope(createPageScope(this.scope));
    }
  };

  private openPageScope(scope: MobileSidebarPageScope | null): void {
    const { globalLogic } = this.deps.context;
    this.pageWork.cancel();
    cancelPageScopeWaiters(this.scopeWaiters);
    this.latestPageContent = null;
    this.unreadScope = null;
    this.scope = scope;
    globalLogic.plugins.pageNoteSources.reader.clear();
    globalLogic.setExternalCurrentPage(this.buildExternalPage());
    globalLogic.setViewerStorageReady(false);
    globalLogic.setCurrentContentEntity(undefined);
    this.bridge?.scheduleStatePush();
    if (scope) this.resolvePageScope(scope);
  }

  private resolvePageScope(scope: MobileSidebarPageScope): void {
    if (!isLibraryPageUrl(scope.pageUrl)) return;
    const { globalLogic, bgModules } = this.deps.context;
    const showPage = (pageId: string) => {
      scope.pageId = pageId;
      globalLogic.activateViewerContent(pageId, { readyForStorageOps: true });
      settlePageScopeWaiters(this.scopeWaiters, scope);
      if (scope.nativeSave === "changedDuringLoad")
        this.refreshPageSavedState(this.getResolvedScope());
      this.bridge?.scheduleStatePush();
      if (this.pageHelperReadyDocumentKey === scope.documentKey) {
        this.syncPageHelper();
      }
    };
    this.pageWork.start({
      kind: "resolve",
      context: "mobile-sidebar:resolve-page",
      work: loadPageEntity({
        globalLogic,
        pageInteractions: bgModules.pageInteractions,
        scope,
      }).pipe(
        Effect.flatMap((pageId) =>
          Effect.try({
            try: () => {
              if (pageId) showPage(pageId);
            },
            catch: (error) => error,
          }),
        ),
      ),
    });
  }

  private onNativeSaveChange = (url?: string) => {
    if (recordNativeSaveChange(this.scope, url))
      this.refreshPageSavedState(this.getResolvedScope());
  };

  private refreshPageSavedState = (
    scope: ResolvedMobileSidebarPageScope | null,
  ): void => {
    const { globalLogic, bgModules } = this.deps.context;
    const userId = globalLogic.state.user?.id;
    if (!scope || scope !== this.scope || !userId) return;
    if (globalLogic.state.contentEntities[scope.pageId]?.unsaved !== true) {
      scope.nativeSave = "none";
      return;
    }
    this.pageWork.start({
      kind: "savedState",
      context: "mobile-sidebar:refresh-saved-page",
      work: findSavedPage({
        pageInteractions: bgModules.pageInteractions,
        pageUrl: scope.pageUrl,
      }).pipe(
        Effect.flatMap((page) =>
          Effect.try({
            try: () => {
              if (page && globalLogic.state.user?.id === userId) {
                this.applySavedPage(scope, page);
              }
            },
            catch: (error) => error,
          }),
        ),
      ),
    });
  };

  private applySavedPage(
    scope: ResolvedMobileSidebarPageScope,
    savedEntity: ContentEntity,
  ): void {
    const { globalLogic } = this.deps.context;
    scope.nativeSave = "none";
    globalLogic.addContentEntitiesToCache([
      { ...savedEntity, unsaved: false } as ContentEntity,
    ]);
    if (savedEntity.id !== scope.pageId) {
      globalLogic.plugins.pageNoteSources.reader.clear();
      scope.pageId = savedEntity.id;
      globalLogic.activateViewerContent(savedEntity.id, {
        readyForStorageOps: true,
      });
      this.loadSavedNotes(scope);
    }
    this.bridge?.scheduleStatePush();
  }

  private loadSavedNotes(scope: ResolvedMobileSidebarPageScope): void {
    this.unreadScope = scope;
    const answerCalls = Effect.sync(() => {
      this.unreadScope = null;
      settlePageScopeWaiters(this.scopeWaiters, scope);
    });
    this.pageWork.start({
      kind: "savedNotes",
      context: "mobile-sidebar:load-saved-notes",
      work: loadAuthoritativePageItems({
        globalLogic: this.deps.context.globalLogic,
        scope,
        pageId: scope.pageId,
      }).pipe(
        Effect.tap(answerCalls),
        Effect.tapError(() => answerCalls),
      ),
    });
  }

  /**
   * The page helper of the current document listens: it gets the whole
   * page state, and its page content is read for AI.
   */
  private syncPageHelper(): void {
    const bridge = this.bridge;
    if (!bridge) {
      return;
    }
    const context = "mobile-sidebar:push-page-state";
    this.pageWork.start({
      kind: "helperState",
      context,
      work: cacheRead(() => bridge.pushInitialState()).pipe(
        // The content is read also when the page did not take the state.
        Effect.catch((error) =>
          Effect.sync(() => this.reportError(error, context)),
        ),
        Effect.andThen(Effect.sync(() => this.refreshPageContent())),
      ),
    });
  }

  /** Reads the page's content for AI; HTML over the size limit is dropped. */
  private refreshPageContent(): void {
    const scope = this.scope;
    const bridge = this.bridge;
    if (
      !scope ||
      !bridge ||
      this.pageHelperReadyDocumentKey !== scope.documentKey
    ) {
      return;
    }
    this.pageWork.start({
      kind: "content",
      context: "mobile-sidebar:read-page-content",
      work: cacheRead(() => bridge.extractPageContent()).pipe(
        Effect.map(({ html: cleanedHtml, text: innerText }) => {
          this.latestPageContent = {
            documentKey: scope.documentKey,
            content: { cleanedHtml, innerText },
          };
        }),
      ),
    });
  }

  private saveCurrentPage(): Promise<void> {
    const scope = this.getResolvedScope();
    const bridge = this.bridge;
    if (!scope || !bridge) {
      return Promise.reject(new Error("The page is not ready to save"));
    }
    const isCurrentScope = () => this.scope === scope;
    return runCacheRead(
      savePageWithHelper({
        globalLogic: this.deps.context.globalLogic,
        pageHelper: bridge.pageHelper,
        scope,
        isCurrentScope,
      }).pipe(
        Effect.flatMap((savedEntity) =>
          Effect.try({
            try: () => {
              if (savedEntity && isCurrentScope()) {
                this.applySavedPage(scope, savedEntity);
              }
            },
            catch: (error) => error,
          }),
        ),
      ),
    );
  }

  // ---- Commands and page intents ----------------------------------------

  /**
   * A page UI event the page helper also sends as a command: a checked
   * event runs now, and the command that follows only opens the panel.
   */
  private handlePageSidebarIntent = (event: ExtUIEvent | null): void => {
    this.pageIntents.add(event != null);
    if (!event) {
      return;
    }
    this.plugins.panel.runWhenSidebarMounted(() => {
      if (event.type === "dashboardSelectorNoteViewRequested") {
        openSelectorNotes(this.deps.context, event.selectorId);
        return;
      }
      this.deps.context.events.emitDetached(event);
    });
  };

  private readPagePost = (event: unknown): (() => void) | null => {
    const { scope } = this;
    const post = readPagePost(event, scope?.pageUrl);
    if (!post) return null;
    return () => {
      if (this.scope === scope) this.openPagePost(post);
    };
  };

  private openPagePost(post: PagePost): void {
    this.pageIntents.add(true);
    this.pageWork.start({
      kind: "post",
      context: "mobile-sidebar:open-post",
      work: openPagePostEffect(this.deps.context, this.plugins.panel, post),
    });
  }

  private runCommand(command: SidebarCommand): void {
    const intent = this.pageIntents.take();
    this.plugins.panel.expectCommandSurface();
    if (intent?.isAccepted) {
      return;
    }
    this.plugins.panel.runWhenSidebarMounted(() =>
      this.runSidebarAction(command),
    );
  }

  private runSidebarAction(command: SidebarCommand): void {
    const { action, selectorId, triggerViewportY } = command;
    const { globalLogic, events } = this.deps.context;
    if (action === "savePage") {
      this.savePageFromCommand();
      return;
    }
    const scope = this.getResolvedScope();
    if (
      action === "showNotes" &&
      selectorId &&
      scope &&
      isInPageScope(globalLogic.state, scope, selectorId)
    ) {
      openSelectorNotes(this.deps.context, selectorId);
      return;
    }
    if (action === "askAi") {
      this.openAskAi();
      return;
    }
    events.emitDetached(
      buildSidebarCommandEvent({
        action,
        layout: this.deps.layout,
        searchMode: command.searchMode,
        triggerViewportY,
      }),
    );
  }

  /**
   * Opens Ask AI about the page. A command can come from the page itself
   * (the app relays the page helper's request), so the run starts only
   * with a tap in the sidebar view, never at once.
   */
  private openAskAi(): void {
    const { globalLogic, events } = this.deps.context;
    this.refreshPageContent();
    events.emitDetached(
      buildAskAiEvent(globalLogic.state, this.getResolvedScope()),
    );
  }

  /**
   * Saves the page without opening a sidebar surface: the panel closes at
   * once unless the save needs the out-of-credits overlay.
   */
  private savePageFromCommand(): void {
    const { globalLogic, events } = this.deps.context;
    const { reportError } = this;
    void runCacheRead(savePageAndReport({ globalLogic, events, reportError }));
    this.plugins.panel.sync({ force: true });
  }
}
