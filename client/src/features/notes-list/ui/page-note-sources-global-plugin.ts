import { LogicPlugin } from "@app/common/features/core/logic/logic-plugin";
import type { SharedNoteSourceListItem } from "@app/common/features/sharing/types";
import { cacheRead } from "@/features/core/utils/cache-read";
import { CachedLoad } from "@/features/core/logic/cached-load";
import { keepUnchanged } from "@/features/core/logic/keep-unchanged";
import { createReader } from "@/features/core/logic/global-reader";
import type { SearchBackgroundRemoteInterface } from "@/features/search/logic/types";
import type {
  PageNoteSourcesGlobalPluginInterface,
  PageNoteSourcesState,
} from "../types";

const empty = (): PageNoteSourcesState => ({
  pageId: null,
  sources: [],
  loadState: "pristine",
  loadError: null,
});

type Search = Pick<
  SearchBackgroundRemoteInterface,
  "listSharedNoteSourcesForContent"
>;

/** Source discovery belongs to the reader document, even while Notes is closed. */
export class PageNoteSourcesGlobalPlugin extends LogicPlugin<
  { search: Search },
  PageNoteSourcesState
> {
  constructor(deps: { search: Search }) {
    super({ deps, initialState: empty() });
  }

  private readonly copies = new CachedLoad<
    { contentId: string; externalId: string },
    { sources: SharedNoteSourceListItem[] }
  >({
    signal: () => this.signal,
    runEffect: (work) => this.executeTask("load", work),
    fetch: (key, signal) =>
      cacheRead(() =>
        this.deps.search.listSharedNoteSourcesForContent(key, { signal }),
      ),
    store: (_, { sources }) =>
      this.setState({ sources: keepUnchanged(this.state.sources, sources) }),
  });

  reset(): void {
    this.copies.reset();
    this.setState(empty());
  }

  readonly reader: PageNoteSourcesGlobalPluginInterface["reader"] =
    createReader(this, {
      clear: () => this.reset(),
      retry: (contentId: string, externalId: string) => {
        if (
          this.state.pageId === contentId &&
          this.state.loadState === "error"
        ) {
          void this.copies.ensure({ contentId, externalId });
        }
      },
      replace: (pageId: string, sources: SharedNoteSourceListItem[]) => {
        if (this.state.pageId !== pageId) return;
        // A lookup that started before this change must not overwrite it.
        this.copies.reset();
        this.setState({ sources, loadState: "success", loadError: null });
      },
      preload: (
        pageId: string,
        externalId: string | null | undefined,
        sources: SharedNoteSourceListItem[],
      ) => {
        this.copies.reset();
        const exact = new Map<string, SharedNoteSourceListItem>();
        let isIncomplete = false;
        for (const source of sources) {
          if (
            source.resourceType === "view" ||
            (source.resourceType === "library_entry" &&
              source.resourceId === pageId)
          ) {
            exact.set(source.sharedResourceId, source);
            // A collaborative link makes its viewers writers, and the page
            // read lists only the people with a stored writer grant.
            if (source.accessMode === "public_link_contribute")
              isIncomplete = true;
          } else if (
            source.resourceType === "library_entry" &&
            source.externalId === externalId
          ) {
            // Another account's copy and a different content type can have the
            // same external ID.
            isIncomplete = true;
          }
        }
        this.setState({
          pageId,
          sources: [...exact.values()],
          loadState: "success",
          loadError: null,
        });
        if (isIncomplete && externalId)
          void this.copies.ensure({ contentId: pageId, externalId });
      },
    });
}
