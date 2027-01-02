import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import { getSiteButtonsIds } from "@/features/core/live/site-buttons/site-buttons-pages";
import { isMemexUrl } from "@/features/core/utils/memex-url-utils";

/** Memex adds its own buttons to these sites on every route. */
const ALWAYS_INJECTED_SITES = ["youtu.be"];

/** Matches whole path segments, so `/watch` does not match `/watchdog`. */
const hasPathPrefix = (pathname: string, prefix: string): boolean =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

function isPathGatedSiteShellRoute(
  location: Pick<Location, "href" | "pathname">,
): boolean {
  const { href, pathname } = location;
  if (isUrlOnDomain(href, ["youtube.com"])) {
    return (
      hasPathPrefix(pathname, "/watch") || hasPathPrefix(pathname, "/shorts")
    );
  }
  return false;
}

/**
 * Whether the page needs the slim site shell for Memex's host-specific buttons
 * or feed listeners, without booting the full in-page UI at page load.
 */
export function pageNeedsSiteShell(page: Pick<Window, "location">): boolean {
  return (
    isUrlOnDomain(page.location.href, ALWAYS_INJECTED_SITES) ||
    isPathGatedSiteShellRoute(page.location)
  );
}

/**
 * Whether Memex loads on this page as the site shell first, now or when the
 * person uses it. The shell has the Logic of the buttons.
 */
export function pageRunsSiteShell(page: Pick<Window, "location">): boolean {
  return (
    pageNeedsSiteShell(page) || getSiteButtonsIds(page.location).length > 0
  );
}

/**
 * Whether the page needs the full in-page UI from the start, rather than the
 * slim site shell or standby loader.
 */
export function pageNeedsFullUi(
  page: Pick<Window, "location" | "document">,
): boolean {
  const { href, hostname } = page.location;
  return (
    // The Memex pages, the tutorial and local or tunnelled Memex servers.
    isMemexUrl(href) ||
    // The Kindle import reads the notebook there.
    hostname.startsWith("read.amazon.") ||
    // The page offers to take tools from extensions.
    (page.document as { modelContext?: unknown }).modelContext != null
  );
}

/**
 * Whether the page needs any in-page UI from the start (either the full UI or
 * the slim site shell), as far as its address and document tell.
 */
export function pageNeedsUi(
  page: Pick<Window, "location" | "document">,
): boolean {
  return pageNeedsFullUi(page) || pageNeedsSiteShell(page);
}
