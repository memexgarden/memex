import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { runTask } from "@app/common/features/core/logic/logic-task";
import { LatestRequest } from "@/features/core/logic/latest-request";
import { waitForAbort } from "@/features/core/utils/cache-read";
import type {
  AttachedPage,
  ContentScriptGlobalUIState,
} from "./content-script-logic-types";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import {
  getContentEntityIdentityIds,
  resolveCurrentContentEntity,
} from "@/features/core/utils/content-entity-cache";
import { isInsideEditor } from "@/features/core/utils/editor-detection";
import { canReadSharedPageNotes, type PageNoteLoad } from "./page-note-load";
import type { ContentScriptPartDeps } from "./content-script-parts";
import { tryAsync } from "./content-script-save-helpers";

type ContentScriptPageLoadControllerDeps = Pick<
  ContentScriptPartDeps,
  | "agentChatEditor"
  | "bgModules"
  | "confirmPageStatusEffect"
  | "events"
  | "getSignal"
  | "getState"
  | "loadNotesForContentId"
  | "loadPageInfoEffect"
  | "pageHelperMode"
  | "plugins"
  | "removePendingSearchEntry"
  | "services"
  | "setState"
  | "subscribe"
>;

/**
 * Runs the page loads of the content script: one load for each page URL,
 * the reset on navigation, the storage readiness and the note load policy
 * of the current page.
 */
export class ContentScriptPageLoadController {
  constructor(private readonly deps: ContentScriptPageLoadControllerDeps) {
    this.pageSignal = deps.getSignal();
  }

  private get state() {
    return this.deps.getState();
  }

  private get signal() {
    return this.deps.getSignal();
  }

  private pageKey?: string;
  private videoId?: string;
  private pageUserId: string | undefined;
  private pageRequests!: LatestRequest;
  private pageSignal: AbortSignal;
  private unsubscribeURLChangeListener: (() => void) | null = null;

  updatePageReadyForStorageOps(
    isReady: boolean,
    updates: Partial<ContentScriptGlobalUIState> = {},
  ): void {
    const didChange = this.state.pageReadyForStorageOps !== isReady;
    this.deps.setState({
      ...updates,
      pageReadyForStorageOps: isReady,
    });

    if (didChange) {
      this.deps.plugins.settings.refreshShortcutBindings();
    }
  }

  getPageNoteLoad(
    contentId: string,
    force?: boolean,
  ): PageNoteLoad | undefined {
    if (
      contentId !== this.state.currentContentEntity ||
      this.deps.pageHelperMode
    )
      return;
    const signal = this.pageSignal;
    const userId = this.state.user?.id;
    return {
      skipPersonal: !force && this.state.initialPersonalNoteCount === 0,
      includeShared: () =>
        canReadSharedPageNotes({
          config:
            this.deps.plugins.settings.state.settings?.featureFlags.config,
          user: this.state.user,
          runtimeConfig: this.deps.services.runtimeConfig,
        }),
      isCurrent: () =>
        !signal.aborted &&
        userId === this.state.user?.id &&
        contentId === this.state.currentContentEntity,
      onPersonalLoaded: () => {
        this.deps.setState({ initialPersonalNoteCount: undefined });
        this.deps.events.emitDetached({ type: "rerenderHighlights" });
      },
      onSharedLoaded: () =>
        this.deps.events.emitDetached({ type: "rerenderHighlights" }),
    };
  }

  private loadCurrentPage(
    documentTitle?: string,
    options?: { reload?: boolean },
  ): Promise<void> {
    const page = this.beginPageLoad(options);
    if (!page) return Promise.resolve();
    // A navigation starts the next page's request, which interrupts this one.
    return runTask({
      name: "loadCurrentPage",
      signal: page.signal,
      deps: this.deps,
      task: () => this.loadCurrentPageEffect(documentTitle, page),
    }).then(() => undefined);
  }

  beginPageLoad({ reload = false }: { reload?: boolean } = {}) {
    const url =
      this.deps.services.globalUIBrowser.getCurrentPageSourceUrlOverride() ??
      window.location.href;
    const key = normalizeUrl(url);
    if (key === this.pageKey && !reload) return null;
    const { pageKey: earlierPageKey, videoId: earlierVideoId } = this;
    const earlierState = this.state;
    this.videoId = extractYoutubeIdFromUrl(url);
    const userId = earlierState.user?.id;
    // The content of the earlier account must not reach the next one.
    const isSameAccount = !this.pageUserId || this.pageUserId === userId;
    this.pageUserId = userId;
    this.resetPageStateForNavigation({
      initial: this.pageKey === undefined,
      isSamePage: key === this.pageKey,
      isSameAccount,
    });
    if (earlierPageKey !== undefined && isSameAccount) {
      this.deps.events.emitDetached({
        type: "pageReplaced",
        videoId: this.videoId,
        pageKey: key,
        earlier: {
          pageKey: earlierPageKey,
          videoId: earlierVideoId,
          contentIds: [
            ...getContentEntityIdentityIds(
              resolveCurrentContentEntity(earlierState),
            ),
          ],
          contentEntities: earlierState.contentEntities,
        },
      });
    }
    this.pageKey = key;
    const signal = this.pageRequests.start();
    this.pageSignal = signal;
    return { url, signal };
  }

  /**
   * Goes on with the page that the small in-page app read, so that its buttons
   * stay. Only a page that is not saved any more loads again. Returns false
   * when the page needs a load of its own.
   */
  adoptPage({ url, userId, read, stopRead }: AttachedPage): boolean {
    this.pageKey = url && normalizeUrl(url);
    this.pageUserId = userId;
    this.videoId = url && extractYoutubeIdFromUrl(url);
    const isOpen =
      url !== undefined &&
      this.pageKey === normalizeUrl(window.location.href) &&
      userId === this.state.user?.id &&
      this.state.csLoadState !== "error";
    if (!isOpen) {
      stopRead();
      return false;
    }
    const signal = this.pageRequests.start();
    this.pageSignal = signal;
    signal.addEventListener("abort", stopRead);
    void runBoundaryEffect(this.goOnWithPageEffect(read, url, signal));
    return true;
  }

  private goOnWithPageEffect(
    read: Promise<void>,
    url: string,
    signal: AbortSignal,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* Effect.promise(() => read);
      if (!(yield* this.deps.confirmPageStatusEffect(url, signal))) {
        void this.loadCurrentPage(document.title, { reload: true });
        return;
      }
      const { currentContentEntity } = this.state;
      if (!currentContentEntity) return;
      // The small app shows no notes, so it did not read them. The loader
      // shows and reports its own failure.
      yield* tryAsync(() =>
        this.deps.loadNotesForContentId(currentContentEntity),
      ).pipe(Effect.ignore);
    }).pipe(Effect.raceFirst(waitForAbort(signal)));
  }

  /** Stops when the page changes. */
  loadCurrentPageEffect(
    documentTitle: string | undefined,
    { url, signal }: { url: string; signal: AbortSignal },
  ): Effect.Effect<void, never> {
    return Effect.gen({ self: this }, function* () {
      yield* this.deps.loadPageInfoEffect(documentTitle, url, signal).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            const message =
              error instanceof Error ? error.message : String(error);
            this.updatePageReadyForStorageOps(false, {
              csLoadState: "error",
              csLoadError: message,
            });
            this.deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "cs-load-page-info-failed",
                errorClass: "yellow",
              },
            });
          }),
        ),
      );
    }).pipe(Effect.raceFirst(waitForAbort(signal)));
  }

  resetPageStateForNavigation({
    initial = false,
    isSamePage = false,
    isSameAccount = true,
  } = {}) {
    const { agentChatEditor } = this.deps;
    if (!initial && !isSamePage) {
      agentChatEditor.leavePage(
        getContentEntityIdentityIds(resolveCurrentContentEntity(this.state)),
      );
    }
    if (!initial) {
      const selection = window.getSelection();
      // Another account on the same page leaves the text that the person selected.
      if (
        !isSamePage &&
        selection?.rangeCount &&
        !isInsideEditor(null, document)
      ) {
        selection.removeAllRanges();
      }
      this.deps.plugins.highlightAnchoring.clearRenderedHighlights();
      if (this.state.currentContentEntity) {
        this.deps.removePendingSearchEntry(this.state.currentContentEntity);
      }
    }
    this.updatePageReadyForStorageOps(false, {
      csLoadState: this.deps.pageHelperMode ? "success" : "running",
      csLoadError: undefined,
      initialPersonalNoteCount: undefined,
      referencesByContentEntityId: {},
      currentContentEntity: undefined,
      // An open chat still shows what it refers to. Another account does not.
      contentEntities:
        isSamePage || !isSameAccount
          ? {}
          : agentChatEditor.pickReferencedEntities(this.state.contentEntities),
      notesLoadStateByContentEntityId: {},
    });
  }

  setupURLChangeListener() {
    if (this.unsubscribeURLChangeListener) {
      return;
    }

    this.unsubscribeURLChangeListener = this.deps.events.listen((e) => {
      if (e.type === "page_urlChanged") {
        // A tab notification can reach the old document during a full navigation.
        if (normalizeUrl(e.url) !== normalizeUrl(window.location.href)) return;
        return this.loadCurrentPage(document.title);
      }
    });
  }

  /**
   * Loads the open page again when the account changes, because its saved
   * state, tags and notes belong to the earlier account. Returns the stop.
   */
  followSignedInAccount(): () => void {
    let userId = this.state.user?.id;
    return this.deps.subscribe(() => {
      const nextUserId = this.state.user?.id;
      if (nextUserId === userId) return;
      userId = nextUserId;
      if (this.pageKey !== undefined)
        void this.loadCurrentPage(document.title, { reload: true });
    });
  }

  /** Resolves once the page's state loaded or failed to load. */
  waitForPageLoad(): Promise<void> {
    const { signal } = this;
    const isSettled = () =>
      signal.aborted ||
      this.state.csLoadState === "success" ||
      this.state.csLoadState === "error";
    return new Promise((resolve) => {
      if (isSettled()) {
        resolve();
        return;
      }
      const settle = () => {
        if (!isSettled()) {
          return;
        }
        unsubscribe();
        signal.removeEventListener("abort", settle);
        resolve();
      };
      const unsubscribe = this.deps.subscribe(settle);
      signal.addEventListener("abort", settle);
    });
  }
  /** Starts the page requests of a new Logic run. */
  startPageRequests(): void {
    this.pageKey = undefined;
    this.pageRequests = new LatestRequest(this.signal);
  }

  getPageKey(): string | undefined {
    return this.pageKey;
  }

  /** Stops the listener that loads the page again after a URL change. */
  stopURLChangeListener(): void {
    this.unsubscribeURLChangeListener?.();
    this.unsubscribeURLChangeListener = null;
  }
}
