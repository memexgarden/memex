import { Logic } from "@app/common/features/core/logic/logic";
import { isTwitterHomeTimelineUrl } from "@/features/core/utils/twitter-timeline-url";
import type { GlobalUIReader } from "@/features/global-ui-state/types";

type PageLocationReader = Pick<
  GlobalUIReader,
  "subscribe" | "getExternalCurrentPage"
>;

interface SidebarPageLocationState {
  pageHref: string;
  documentTitle: string;
  isTwitterHomeTimelinePage: boolean;
  isContentViewerRoute: boolean;
}

interface SidebarPageLocationInputs {
  mobileBrowserUrl?: string;
}

function readPageLocation(
  globalReader: PageLocationReader,
): SidebarPageLocationState {
  // The mobile sidebar view is a Memex page next to the page it works on:
  // the app reports that page's URL and title.
  const externalPage = globalReader.getExternalCurrentPage();
  if (externalPage) {
    return {
      pageHref: externalPage.url,
      documentTitle: externalPage.title,
      isTwitterHomeTimelinePage: false,
      isContentViewerRoute: false,
    };
  }
  const { href, pathname } = window.location;
  return {
    pageHref: href,
    documentTitle: document.title,
    isTwitterHomeTimelinePage: isTwitterHomeTimelineUrl(),
    isContentViewerRoute: pathname === "/read" || pathname.startsWith("/read/"),
  };
}

/**
 * Holds the host page's location and title as state, so the compiled Sidebar
 * reads them again after an in-page navigation instead of keeping a cached
 * value. A navigation resets the global page state, so the location is read
 * again on each global state change and when the mobile browser reports a
 * new URL. In the mobile sidebar view the page is the one the app shows
 * next to it.
 */
export class SidebarPageLocationLogic extends Logic<
  {
    globalReader: PageLocationReader;
    initialInputs: SidebarPageLocationInputs;
  },
  SidebarPageLocationState
> {
  constructor(deps: {
    globalReader: PageLocationReader;
    initialInputs: SidebarPageLocationInputs;
  }) {
    super({ deps, initialState: readPageLocation(deps.globalReader) });
  }

  protected async onInitialize(): Promise<void> {
    this.registerCleanup(
      this.deps.globalReader.subscribe(() => this.syncPageLocation()),
    );
    this.syncPageLocation();
  }

  protected onInputsChange(): void {
    this.syncPageLocation();
  }

  private syncPageLocation(): void {
    this.setState(readPageLocation(this.deps.globalReader));
  }
}
