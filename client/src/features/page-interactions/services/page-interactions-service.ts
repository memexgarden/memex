import { Effect } from "effect";
import type { BackgroundServicesDeps } from "@/features/core/live/services/background/types";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { PageInteractionsServiceInterface } from "./types";
import type {
  PageEntity,
  SubstackPostEntity,
} from "@app/common/features/page-interactions/types";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";

interface Deps extends Pick<
  BackgroundServicesDeps,
  "webExtAPIs" | "contentScriptRpcClient"
> {
  logger: LoggerServiceInterface;
}

const tryAsync = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

export class PageInteractionsService implements PageInteractionsServiceInterface {
  constructor(private readonly deps: Deps) {}

  private getTabsForCurrentWindow(
    callingTabId?: number,
  ): Effect.Effect<chrome.tabs.Tab[], unknown> {
    const { tabs } = this.deps.webExtAPIs;
    return Effect.gen(function* () {
      if (callingTabId != null) {
        const callingTab = yield* tryAsync(() => tabs.get(callingTabId));
        if (callingTab.windowId != null) {
          return yield* tryAsync(() =>
            tabs.query({ windowId: callingTab.windowId }),
          );
        }
      }

      const [activeTab] = yield* tryAsync(() =>
        tabs.query({ active: true, currentWindow: true }),
      );
      return yield* tryAsync(() =>
        tabs.query(
          activeTab?.windowId != null
            ? { windowId: activeTab.windowId }
            : { currentWindow: true },
        ),
      );
    });
  }

  getPageEntityDataFromTab: PageInteractionsServiceInterface["getPageEntityDataFromTab"] =
    (tabId) =>
      tryAsync(() =>
        this.deps
          .contentScriptRpcClient({ tabId })
          .contentExtraction.getCurrentPageData(),
      ).pipe(
        Effect.catch((error) => {
          this.deps.logger.error(
            "Failed to get page entity data via messaging",
            { error },
          );
          // Fallback to basic tab data if content script is not available
          return tryAsync(() => this.deps.webExtAPIs.tabs.get(tabId)).pipe(
            Effect.map(
              (tab) =>
                ({
                  url: tab.url ?? "",
                  user_id: "",
                  title: tab.title ?? "",
                  favicon_url: tab.favIconUrl,
                  normalized_url: normalizeUrl(tab.url ?? ""),
                  created_at: Date.now(),
                  updated_at: Date.now(),
                }) as Partial<PageEntity | SubstackPostEntity>,
            ),
          );
        }),
      );

  getCurrentWindowTabs: PageInteractionsServiceInterface["getCurrentWindowTabs"] =
    (callingTabId) =>
      this.getTabsForCurrentWindow(callingTabId).pipe(
        Effect.map((tabs) =>
          tabs.map(({ id, title, url, favIconUrl }) => ({
            id,
            title,
            url,
            faviconUrl: favIconUrl,
          })),
        ),
      );

  extractPageContentFromTabId: PageInteractionsServiceInterface["extractPageContentFromTabId"] =
    (tabId) =>
      tryAsync(() =>
        this.deps
          .contentScriptRpcClient({ tabId })
          .contentExtraction.extractPageContent(),
      ).pipe(
        Effect.tapError((error) =>
          Effect.sync(() =>
            this.deps.logger.error(
              "Failed to extract page content via messaging",
              { error },
            ),
          ),
        ),
      );
}
