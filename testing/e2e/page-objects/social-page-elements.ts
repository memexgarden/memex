import type { Browser } from "@e2e-dev/web";
import {
  X_POST_ELEMENTS,
  REDDIT_POST_ELEMENTS,
  FACEBOOK_REEL_ELEMENTS,
  INSTAGRAM_POST_ELEMENTS,
  LINKEDIN_POST_ELEMENTS,
  TIKTOK_VIDEO_ELEMENTS,
} from "@app/common/features/social-media/utils/post-page-elements";

const elements: Record<string, Record<string, string>> = {
  twitter: X_POST_ELEMENTS,
  reddit: REDDIT_POST_ELEMENTS,
  facebook: FACEBOOK_REEL_ELEMENTS,
  instagram: INSTAGRAM_POST_ELEMENTS,
  linkedin: LINKEDIN_POST_ELEMENTS,
  tiktok: TIKTOK_VIDEO_ELEMENTS,
};
export async function missingPostElements(browser: Browser, site: string) {
  const selectors = elements[site];
  if (!selectors) return [];
  return browser.evaluate(
    (all: Record<string, string>) =>
      Object.entries(all)
        .filter(([, selector]) => !document.querySelector(selector))
        .map(([name]) => name),
    selectors,
  );
}
