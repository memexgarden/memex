import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import { isMemexTutorialPage } from "@/features/core/utils/memex-url-utils";

/** The site itself. The Memex pages with Reddit posts are not part of it. */
export function isRedditPage(location: Pick<Location, "href">): boolean {
  return isUrlOnDomain(location.href, ["reddit.com"]);
}

/** Reddit, and the Memex pages that show Reddit posts. */
export function showsSaveButtons(
  location: Pick<Location, "hostname" | "href">,
): boolean {
  const { hostname, href } = location;
  return (
    isRedditPage(location) ||
    hostname.includes("memex.garden") ||
    hostname.includes("localhost") ||
    isMemexTutorialPage(href)
  );
}
