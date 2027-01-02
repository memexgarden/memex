/** Parts of a post the extension reads on the site and on its offline copy. */
export const X_POST_ELEMENTS = {
  post: "article",
  statusLink: 'a[href*="/status/"]',
  action: "[data-engagement-action]",
};
export const REDDIT_POST_ELEMENTS = {
  post: "shreddit-post",
  actions: '[data-testid="action-row"], [slot="actionRow"]',
};

export const INSTAGRAM_POST_ELEMENTS = {
  link: ['a[href*="/p/"]', 'a[href*="/reel/"]', 'a[href*="/reels/"]'].join(
    ", ",
  ),
};

export const FACEBOOK_REEL_ELEMENTS = {
  like: '[role="button"][aria-label="Like"]',
  react: '[role="button"][aria-label="React"]',
  options: '[role="button"][aria-label="More options"]',
};

export const TIKTOK_VIDEO_ELEMENTS = {
  action: '[data-e2e="like-icon"], [data-e2e="favorite-icon"]',
  card: '[data-e2e="recommend-list-item-container"]',
};
export const LINKEDIN_POST_ELEMENTS = { item: '[role="menuitem"]' };
