/** Where the privacy policy shows the question about usage data to a visitor. */
export const USAGE_QUESTION_PLACE_ID = "usage-question";

export const isPrivacyPage = (pathname: string): boolean =>
  /^\/privacy\/*$/.test(pathname);
