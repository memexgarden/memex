import type { Browser } from "@e2e-dev/web";

/** What happened to an element since the test began to follow it. */
export interface FollowedPageElement {
  read(): Promise<{
    /** The page still has the first element, not a new one in its place. */
    isSame: boolean;
    /** How often the page did not show it, and for how long. */
    timesGone: number;
    goneMs: number;
  }>;
}

export const STAYED = { isSame: true, timesGone: 0, goneMs: 0 };

/**
 * Follows an element that Memex added to a page. One that Memex takes away and
 * draws again looks the same afterwards, so only the page itself can tell. An
 * element with a shadow root shows when that root has a button. One that a style
 * hides counts as gone.
 */
export async function followPageElement(
  browser: Browser,
  selector: string,
): Promise<FollowedPageElement> {
  await browser.evaluate((selector) => {
    const find = () => document.querySelector(selector);
    const isShown = (element: Element | null) =>
      element !== null &&
      (element.shadowRoot
        ? (element.shadowRoot
            .querySelector("button")
            ?.checkVisibility({ visibilityProperty: true }) ?? false)
        : element.checkVisibility({ visibilityProperty: true }));
    const first = find();
    if (!isShown(first)) throw new Error(`The page has no ${selector}`);
    const followed = { isSame: true, timesGone: 0, goneMs: 0 };
    let goneSince: number | null = null;
    const watched = new Set<Node>();
    const watch = (node: Node | null | undefined) => {
      if (!node || watched.has(node)) return;
      watched.add(node);
      observer.observe(node, {
        attributeFilter: ["class", "hidden", "style"],
        childList: true,
        subtree: true,
      });
    };
    // Runs after each change of the page and before the next picture of it.
    const observer = new MutationObserver(() => {
      const now = find();
      if (now !== first) followed.isSame = false;
      watch(now?.shadowRoot);
      if (!isShown(now) && goneSince === null) {
        goneSince = performance.now();
        followed.timesGone++;
      } else if (isShown(now) && goneSince !== null) {
        followed.goneMs += Math.round(performance.now() - goneSince);
        goneSince = null;
      }
    });
    watch(document);
    watch(first?.shadowRoot);
    Object.assign(window, { memexE2eFollowed: followed });
    return true;
  }, selector);
  return {
    read: () =>
      browser.evaluate(
        () =>
          (
            window as unknown as {
              memexE2eFollowed: Awaited<
                ReturnType<FollowedPageElement["read"]>
              >;
            }
          ).memexE2eFollowed,
      ),
  };
}
