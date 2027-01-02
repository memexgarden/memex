import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import { showPressWait } from "@/features/core/live/site-buttons/show-press-wait";
import type {
  SiteButtons,
  SiteButtonsPage,
  SitePressState,
} from "@/features/core/live/site-buttons/types";
import { isLinkedInHost } from "../utils/content-script-host";
import { followAddTagsPresses } from "../utils/linkedin-add-tags-presses";
import { setMenuItemState } from "../utils/linkedin-menu-item-state";
import {
  OPEN_POST_MENU_ITEM_CLASS,
  PRIVATE_POST_MENU_ITEM_CLASS,
  SAVE_POST_MENU_ITEM_CLASS,
  removeInjectedMenuItems,
} from "../utils/linkedin-menu-items";
import {
  getDetailControlMenusFromNode,
  getEmbedMenuItemsFromNode,
  getPrivatePostReportMenuItemsFromNode,
  holdsMenuPart,
} from "../utils/linkedin-menu-search";
import { injectPrivatePostMenuItem } from "../utils/linkedin-private-post-item";
import {
  injectIntoDetailControlMenu,
  injectSavePostMenuItem,
  type SavePostItemDeps,
} from "../utils/linkedin-save-post-item";

/**
 * What the person chose in the menu of a post. Without `postUrl` the item lost
 * its post, which the Logic reports. "open" comes only then, because the
 * browser opens the post itself.
 */
export type LinkedInPostRequest =
  | { action: "save"; postUrl?: string; quotedPostUrl?: string }
  | { action: "tag"; postUrl?: string; pill: HTMLElement }
  | { action: "open"; postUrl?: undefined };

type LinkedInPage = SiteButtonsPage<LinkedInPostRequest>;

const ITEM_CLASSES = [
  SAVE_POST_MENU_ITEM_CLASS,
  OPEN_POST_MENU_ITEM_CLASS,
  PRIVATE_POST_MENU_ITEM_CLASS,
];

const ITEM_STATES: Record<SitePressState, "running" | "success" | "error"> = {
  running: "running",
  done: "success",
  failed: "error",
};

/** The items that Memex adds to the menu of each post. */
export const linkedInButtons: SiteButtons<LinkedInPostRequest> = {
  id: "linkedin",
  mount(page) {
    const { document, signal } = page;
    if (!isLinkedInHost(document.location)) return;
    const deps = createItemDeps(page);
    const start = () => {
      removeItems(document);
      injectIntoMenus(deps, document);
      followMenus(deps, signal);
    };
    followAddTagsPresses(deps, signal, deps.onAddTags);
    signal.addEventListener("abort", () => removeItems(document));
    if (document.body) start();
    else {
      document.addEventListener("DOMContentLoaded", start, {
        once: true,
        signal,
      });
    }
  },
};

function removeItems(document: Document): void {
  for (const name of ITEM_CLASSES) removeInjectedMenuItems(document, name);
}

function createItemDeps({
  document,
  host,
  signal,
}: LinkedInPage): SavePostItemDeps {
  // LinkedIn makes the items of a menu again each time that it opens, and the
  // same press must not wait twice for the app.
  const saveRequests = new Map<string, LinkedInPostRequest>();
  const tagRequests = new WeakMap<HTMLElement, LinkedInPostRequest>();
  const lastPresses = new WeakMap<HTMLElement, object>();
  const deps: SavePostItemDeps = {
    document,
    onAdded: (menuItem) => {
      followButtonIntent(menuItem, host, signal);
      // The person opened this menu. An item in a menu that LinkedIn makes by
      // itself must not load the app.
      if (navigator.userActivation?.isActive !== false) host.prepare();
    },
    onSave: (menuItem) => {
      const { linkedinPostUrl, linkedinQuotedPostUrl, loadState } =
        menuItem.dataset;
      if (loadState === "running" || loadState === "success") return;
      const key = `${linkedinPostUrl} ${linkedinQuotedPostUrl ?? ""}`;
      const request: LinkedInPostRequest = saveRequests.get(key) ?? {
        action: "save",
        postUrl: linkedinPostUrl,
        quotedPostUrl: linkedinQuotedPostUrl,
      };
      saveRequests.set(key, request);
      const press = {};
      lastPresses.set(menuItem, press);
      host.use(request, (state) => {
        if (state === "done") saveRequests.delete(key);
        if (
          lastPresses.get(menuItem) === press &&
          // The menu can show another post by now.
          menuItem.dataset.linkedinPostUrl === linkedinPostUrl
        ) {
          setMenuItemState(deps, menuItem, ITEM_STATES[state]);
        }
      });
    },
    onAddTags: (pill) => {
      const postUrl = pill.dataset.linkedinPostUrl;
      const known = tagRequests.get(pill);
      const request: LinkedInPostRequest =
        known && known.postUrl === postUrl
          ? known
          : { action: "tag", postUrl, pill };
      tagRequests.set(pill, request);
      host.use(request, showPressWait(pill));
    },
    onOpen: (menuItem) => {
      const { linkedinPostUrl } = menuItem.dataset;
      if (linkedinPostUrl) {
        document.defaultView?.open(
          linkedinPostUrl,
          "_blank",
          "noopener,noreferrer",
        );
      } else {
        host.use({ action: "open" });
      }
    },
  };
  return deps;
}

function injectIntoMenus(deps: SavePostItemDeps, root: ParentNode): void {
  for (const detailMenu of getDetailControlMenusFromNode(deps, root)) {
    injectIntoDetailControlMenu(deps, detailMenu);
  }
  for (const embedMenuItem of getEmbedMenuItemsFromNode(deps, root)) {
    injectSavePostMenuItem(deps, embedMenuItem);
  }
  for (const reportMenuItem of getPrivatePostReportMenuItemsFromNode(
    deps,
    root,
  )) {
    injectPrivatePostMenuItem(deps, reportMenuItem);
  }
}

function followMenus(deps: SavePostItemDeps, signal: AbortSignal): void {
  const observer = new MutationObserver((mutations) => {
    // LinkedIn often changes one element several times in a row.
    const changed = new Set<Node>();
    for (const { addedNodes, target, type } of mutations) {
      if (type === "attributes") changed.add(target);
      for (const node of addedNodes) changed.add(node);
    }
    for (const node of changed) {
      if (node instanceof Element && node.isConnected && holdsMenuPart(node)) {
        injectIntoMenus(deps, node);
      }
    }
  });
  observer.observe(deps.document.body, {
    attributeFilter: ["aria-hidden", "class"],
    attributes: true,
    childList: true,
    subtree: true,
  });
  signal.addEventListener("abort", () => observer.disconnect());
}
