import type { LibrarySearchMode } from "@app/common/features/search/types";
import { MobilePageFind } from "./mobile-page-find";
import { Logic } from "@app/common/features/core/logic/logic";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import type {
  MobilePageHelperChromeState,
  MobilePageHelperSidebarOpener,
} from "../page-helper/types";
import {
  MOBILE_BROWSER_NAVIGATION_COMMAND_MESSAGE_TYPE,
  MOBILE_BROWSER_NAVIGATION_STATE_MESSAGE_TYPE,
  MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
  type MobileBrowserNavigationStateMessage,
} from "@/features/mobile-browser/types";

type MobileBrowserNavigationState = Pick<
  MobileBrowserNavigationStateMessage,
  "canGoBack" | "canGoForward" | "url"
>;

/** Authoritative chrome state pushed from the trusted sidebar view. */
export interface MobileCoreChromeStateSource {
  getSnapshot(): MobilePageHelperChromeState;
  subscribe(listener: (state: MobilePageHelperChromeState) => void): () => void;
}

export interface MobileInPageUiLogicDependencies {
  browserWindow: Window;
  chromeStateSource?: MobileCoreChromeStateSource;
  postMobileBridgeMessage: (message: unknown) => void;
  sidebar?: MobilePageHelperSidebarOpener;
}

export interface MobileInPageUiLogicState {
  navigationState: MobileBrowserNavigationState;
  searchMode: LibrarySearchMode | "page";
  pageSearch?: { query: string; current: number; total: number };
  keyboardInset?: number;
  /**
   * Title pushed by the trusted sidebar view: undefined before its first
   * push, null when it has none (the pill then shows `documentTitle`).
   */
  pushedTitle?: string | null;
  pushedPage?: MobilePageHelperChromeState["page"];
  /**
   * The page's own title, shown while the trusted view has none. It never
   * leaves this page: the bars are drawn in the page itself.
   */
  documentTitle: string | null;
}

export function getCurrentMobilePage({
  navigationState,
  pushedPage,
}: MobileInPageUiLogicState) {
  return pushedPage &&
    normalizeUrl(pushedPage.url) === normalizeUrl(navigationState.url)
    ? pushedPage
    : null;
}

export function getMobilePageSavedState(
  state: MobileInPageUiLogicState,
): boolean | null {
  return getCurrentMobilePage(state)?.isSaved ?? null;
}

function readDocumentTitle(browserWindow: Window): string | null {
  const title = browserWindow.document?.title?.trim();
  return title && title.length > 0 ? title : null;
}

export class MobileInPageUiLogic extends Logic<
  Pick<
    MobileInPageUiLogicDependencies,
    "browserWindow" | "chromeStateSource"
  > & {
    initialInputs: Omit<
      MobileInPageUiLogicDependencies,
      "browserWindow" | "chromeStateSource"
    >;
  },
  MobileInPageUiLogicState
> {
  // The document can change URL before its native navigation event arrives.
  private pendingPage?: MobilePageHelperChromeState;

  constructor(
    deps: Pick<
      MobileInPageUiLogicDependencies,
      "browserWindow" | "chromeStateSource"
    > & {
      initialInputs: Omit<
        MobileInPageUiLogicDependencies,
        "browserWindow" | "chromeStateSource"
      >;
    },
  ) {
    super({
      deps,
      initialState: {
        navigationState: {
          url: deps.browserWindow.location.href,
          canGoBack: false,
          canGoForward: false,
        },
        searchMode: "page",
        documentTitle: readDocumentTitle(deps.browserWindow),
      },
    });
  }

  private applyChromeState = (update: MobilePageHelperChromeState): void => {
    const { page } = update;
    if (page) {
      const url = normalizeUrl(page.url);
      if (url !== normalizeUrl(this.deps.browserWindow.location.href)) return;
      if (url !== normalizeUrl(this.state.navigationState.url)) {
        this.pendingPage = update;
        return;
      }
    }
    if ("page" in update) this.pendingPage = undefined;
    this.setState({
      ...("title" in update ? { pushedTitle: update.title } : {}),
      ...("page" in update ? { pushedPage: page } : {}),
    });
  };

  protected async onInitialize(): Promise<void> {
    const handleNativeMessage = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail as
        MobileBrowserNavigationStateMessage | undefined;

      if (detail?.type !== MOBILE_BROWSER_NAVIGATION_STATE_MESSAGE_TYPE) {
        return;
      }

      if (detail.url !== this.state.navigationState.url) {
        if (this.pageFind) this.clearPageSearch();
        this.setState({ searchMode: "page" });
      }
      const url = normalizeUrl(detail.url);
      const changedPage = url !== normalizeUrl(this.state.navigationState.url);
      const pending = this.pendingPage;
      const next =
        pending?.page && normalizeUrl(pending.page.url) === url
          ? pending
          : undefined;
      if (changedPage) this.pendingPage = undefined;
      this.setState({
        ...(changedPage
          ? { pushedPage: next?.page, pushedTitle: next?.title }
          : {}),
        navigationState: {
          url: detail.url,
          canGoBack: detail.canGoBack,
          canGoForward: detail.canGoForward,
        },
        documentTitle: readDocumentTitle(this.deps.browserWindow),
      });
    };
    const chromeStateSource = this.deps.chromeStateSource;
    if (chromeStateSource) {
      this.registerCleanup(chromeStateSource.subscribe(this.applyChromeState));
      // Subscribe before reading so a concurrent page update cannot be lost.
      this.applyChromeState(chromeStateSource.getSnapshot());
    }

    this.deps.browserWindow.addEventListener(
      MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
      handleNativeMessage,
      { signal: this.signal },
    );
    const viewport = this.deps.browserWindow.visualViewport;
    viewport?.addEventListener("resize", this.updateKeyboardInset, {
      signal: this.signal,
    });
    viewport?.addEventListener("scroll", this.updateKeyboardInset, {
      signal: this.signal,
    });
    this.registerCleanup(() => {
      this.pageFind?.dispose();
      this.deps.browserWindow.removeEventListener(
        MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
        handleNativeMessage,
      );
    });
  }

  navigateBack = (): void => {
    this.sendNavigationCommand("back");
  };

  navigateForward = (): void => {
    this.sendNavigationCommand("forward");
  };

  openMenu = (triggerViewportY: number | null): void => {
    this.currentInputs.sidebar?.openSidebar(
      "menu",
      undefined,
      triggerViewportY ?? undefined,
    );
  };

  openAskAi = (): void => {
    this.currentInputs.sidebar?.openSidebar("askAi");
  };

  openNotes = (): void => {
    this.currentInputs.sidebar?.openSidebar("showNotes");
  };

  private pageFind?: MobilePageFind;

  private updateKeyboardInset = (): void => {
    const view = this.deps.browserWindow;
    const viewport = view.visualViewport;
    if (!this.pageFind || !viewport) return;
    const keyboardInset = Math.max(
      0,
      view.innerHeight - viewport.height - viewport.offsetTop,
    );
    if (keyboardInset !== this.state.keyboardInset)
      this.setState({ keyboardInset });
  };

  openSearch = (): void => this.selectSearchMode(this.state.searchMode);

  selectSearchMode = (mode: MobileInPageUiLogicState["searchMode"]): void => {
    this.setState({ searchMode: mode });
    if (mode === "page") {
      this.pageFind = new MobilePageFind(
        this.deps.browserWindow.document,
        (result) => {
          if (this.state.pageSearch)
            this.setState({
              pageSearch: { ...this.state.pageSearch, ...result },
            });
        },
      );
      this.setState({ pageSearch: { query: "", current: 0, total: 0 } });
      this.updateKeyboardInset();
      return;
    }
    this.currentInputs.sidebar?.openSidebar(
      "search",
      undefined,
      undefined,
      mode,
    );
  };

  handlePageSearchKey = (
    event: Pick<
      KeyboardEvent,
      "key" | "shiftKey" | "stopPropagation" | "preventDefault"
    > & {
      nativeEvent: Pick<KeyboardEvent, "isComposing">;
    },
  ): void => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") this.clearPageSearch();
    if (event.key === "Enter") {
      event.preventDefault();
      this.moveToMatch(event.shiftKey ? -1 : 1);
    }
  };

  setPageQuery = (query: string): void => {
    if (!this.pageFind) return;
    this.setState({ pageSearch: { query, ...this.pageFind.search(query) } });
  };

  moveToMatch = (direction: 1 | -1): void => {
    if (!this.pageFind || !this.state.pageSearch) return;
    this.setState({
      pageSearch: {
        ...this.state.pageSearch,
        ...this.pageFind.move(direction),
      },
    });
  };

  clearPageSearch = (): void => {
    this.pageFind?.dispose();
    this.pageFind = undefined;
    this.setState({ pageSearch: undefined, keyboardInset: undefined });
  };

  openTags = (): void => {
    this.currentInputs.sidebar?.openSidebar("addTag");
  };

  savePage = (): void => {
    this.currentInputs.sidebar?.openSidebar("savePage");
  };

  private sendNavigationCommand(command: "back" | "forward"): void {
    this.currentInputs.postMobileBridgeMessage({
      type: MOBILE_BROWSER_NAVIGATION_COMMAND_MESSAGE_TYPE,
      command,
    });
  }
}
