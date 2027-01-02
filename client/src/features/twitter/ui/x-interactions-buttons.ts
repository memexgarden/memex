import { X_POST_ELEMENTS } from "@app/common/features/social-media/utils/post-page-elements";
import type { TwitterSaveType } from "@app/common/features/content-tags/types";
import type { SiteButtons } from "@/features/core/live/site-buttons/types";
import { getTweetUrlFromElement } from "@/features/social-media/utils/extract-twitter-metadata";

/** The person liked, bookmarked or reposted this post with a button of X. */
export interface XInteractionRequest {
  /** Null when the page did not tell the address of the post. */
  url: string | null;
  saveType: TwitterSaveType;
  /**
   * False for a repost button, which can open a menu instead of reposting. At
   * the next click or key the page shows it: true, or undefined for no menu.
   */
  openedMenu?: boolean;
}

export const RETWEET_CONFIRMATION_SELECTOR = [
  '[data-testid="retweetConfirm"]',
  '[data-testid="retweetConfirmConfirmButton"]',
  '[data-testid="repostDropdownRepostBtn"]',
].join(", ");

const INTERACTION_SELECTOR = [
  "like",
  "bookmark",
  "retweet",
  "retweetConfirm",
  "retweetConfirmConfirmButton",
  "repostDropdownRepostBtn",
  "unlike",
  "removeBookmark",
  "unretweet",
  "unretweetConfirm",
]
  .map((id) => `[data-testid="${id}"]`)
  .join(", ");

// X dropped data-testid from post actions (Dec 2026). Each action now sits in
// a wrapper with data-engagement-action="<action>", and its button carries
// aria-pressed="true" when the action is already on. The click listener runs
// in the capture phase, before X toggles the button, so a pressed button means
// the click undoes the action.
const INTERACTION_BY_ENGAGEMENT_ACTION: Record<
  string,
  { on: string; off: string }
> = {
  like: { on: "like", off: "unlike" },
  bookmark: { on: "bookmark", off: "removeBookmark" },
};

/** Only a click on the action's button counts, never one on its wrapper. */
function getEngagementInteraction(target: HTMLElement): {
  element: HTMLElement;
  interaction: string;
} | null {
  const button = target.closest<HTMLElement>('button, [role="button"]');
  const container = button?.closest<HTMLElement>(X_POST_ELEMENTS.action);
  if (!button || !container) {
    return null;
  }
  const mapping =
    INTERACTION_BY_ENGAGEMENT_ACTION[
      container.getAttribute("data-engagement-action") ?? ""
    ];
  if (!mapping) {
    return null;
  }
  return {
    element: button,
    interaction:
      button.getAttribute("aria-pressed") === "true" ? mapping.off : mapping.on,
  };
}

/**
 * X's repost button only opens a menu (outside the post, role="menu",
 * labelled by that button) whose first item reposts and whose second quotes.
 * The items carry only their translated text, so the first item counts.
 * Returns the repost button when the click confirms a repost.
 */
function getRepostConfirmTrigger(target: HTMLElement): HTMLElement | null {
  const item = target.closest<HTMLElement>('[role="menuitem"]');
  const menu = item?.closest<HTMLElement>('[role="menu"]');
  const triggerId = menu?.getAttribute("aria-labelledby");
  const trigger = triggerId
    ? target.ownerDocument.getElementById(triggerId)
    : null;
  if (
    !item ||
    !menu ||
    !trigger?.closest('[data-engagement-action="retweet"]') ||
    trigger.getAttribute("aria-pressed") === "true" ||
    menu.querySelector('[role="menuitem"]') !== item
  ) {
    return null;
  }
  return trigger;
}

/** Follows the clicks on X's own buttons. It adds nothing to the page. */
export const xInteractionsButtons: SiteButtons<XInteractionRequest> = {
  id: "xInteractions",
  isSitePress: () => true,
  mount({ document, host, signal }) {
    /** The repost whose menu can be open now. */
    let pendingRepost: XInteractionRequest | null = null;

    /** Runs before X closes the menu, for as long as it can be open. */
    const followRepostMenu = (): void => {
      if (!pendingRepost || pendingRepost.openedMenu) return;
      if (document.querySelector(RETWEET_CONFIRMATION_SELECTOR)) {
        pendingRepost.openedMenu = true;
      } else {
        delete pendingRepost.openedMenu;
        pendingRepost = null;
      }
    };

    /** Null when this click does not like, bookmark or repost a post. */
    const readRequest = (target: HTMLElement): XInteractionRequest | null => {
      const repostTrigger = getRepostConfirmTrigger(target);
      if (repostTrigger) {
        return {
          saveType: "retweet",
          url: getTweetUrlFromElement(repostTrigger),
        };
      }
      const testIdElement = target.closest<HTMLElement>(INTERACTION_SELECTOR);
      const engagement = testIdElement
        ? null
        : getEngagementInteraction(target);
      const element = testIdElement ?? engagement?.element;
      if (!element) return null;

      const interaction =
        engagement?.interaction ?? element.getAttribute("data-testid");
      switch (interaction) {
        case "like":
        case "bookmark":
          return {
            saveType: interaction,
            url: getTweetUrlFromElement(element),
          };
        case "retweet":
          return {
            saveType: "retweet",
            url: getTweetUrlFromElement(element),
            openedMenu: false,
          };
        case "retweetConfirm":
          return {
            saveType: "retweet",
            url: getTweetUrlFromElement(element) ?? pendingRepost?.url ?? null,
          };
        case "retweetConfirmConfirmButton":
        case "repostDropdownRepostBtn":
          return {
            saveType: "retweet",
            url: pendingRepost?.url ?? window.location.href,
          };
        default:
          // The click undoes an action.
          pendingRepost = null;
          return null;
      }
    };

    // X can stop an event before it reaches the document.
    const options = { capture: true, passive: true, signal };
    document.addEventListener("keydown", followRepostMenu, options);
    document.addEventListener(
      "click",
      ({ target }) => {
        followRepostMenu();
        const request = readRequest(target as HTMLElement);
        if (!request) return;
        pendingRepost = request.openedMenu === false ? request : null;
        host.use(request);
      },
      options,
    );
  },
};
