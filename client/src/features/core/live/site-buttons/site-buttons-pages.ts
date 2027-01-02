import { isArxivButtonsPage } from "@/features/arxiv/utils/content-script-host";
import { isInstagramPage } from "@/features/instagram/utils/content-script-host";
import { isFacebookHost } from "@/features/facebook/utils/content-script-host";
import { isLinkedInHost } from "@/features/linkedin/utils/content-script-host";
import { isRedditPage } from "@/features/reddit/utils/content-script-host";
import { getSocialVideoPostTypeForHost } from "@/features/social-media/utils/social-video-host";
import { isTikTokHost } from "@/features/tiktok/utils/content-script-host";
import { isXVideoSummaryHost } from "@/features/twitter-video-summary/utils/content-script-host";

type PageAddress = Pick<
  Location,
  "hostname" | "href" | "pathname" | "protocol"
>;

/**
 * The buttons of a site that work without an app, and the pages that have
 * them. Every tab holds this table, so it has only tests of the address. The
 * code of the buttons is in `content-script-site-buttons.ts`.
 */
const SITE_BUTTONS_PAGES = {
  arxiv: isArxivButtonsPage,
  instagram: isInstagramPage,
  instagramVideo: isInstagramPage,
  facebook: isFacebookHost,
  linkedin: isLinkedInHost,
  reddit: isRedditPage,
  tiktok: isTikTokHost,
  xInteractions: isXVideoSummaryHost,
  xVideo: isXVideoSummaryHost,
  video: ({ hostname }) => getSocialVideoPostTypeForHost(hostname) !== null,
} satisfies Record<string, (location: PageAddress) => boolean>;

export type SiteButtonsId = keyof typeof SITE_BUTTONS_PAGES;

/** The buttons that belong on this page before the person uses Memex. */
export function getSiteButtonsIds(location: PageAddress): SiteButtonsId[] {
  const ids = Object.keys(SITE_BUTTONS_PAGES) as SiteButtonsId[];
  return ids.filter((id) => SITE_BUTTONS_PAGES[id](location));
}
