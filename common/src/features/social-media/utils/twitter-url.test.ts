import { describe, expect, it } from "vitest";
import {
  detectContentType,
  getContentIdForUrl,
} from "@app/common/features/core/utils/content/content-entity-utils";
import { getTwitterProfileIdFromUrl } from "./twitter-url";

describe("X profile URLs", () => {
  it.each([
    ["https://x.com/homebrew", "homebrew"],
    ["https://x.com/privacytools", "privacytools"],
    ["https://x.com/HomeBrew", "homebrew"],
    ["https://twitter.com/homebrew/with_replies", "homebrew"],
    ["x.com/homebrew?lang=en", "homebrew"],
  ])("identifies %s as the profile %s", (url, id) => {
    expect(detectContentType(url)).toBe("twitterProfile");
    expect(getContentIdForUrl(url)).toBe(id);
  });

  it.each([
    "https://x.com/home",
    "https://x.com/home/",
    "https://x.com/privacy",
    "https://x.com/en/privacy",
    "https://x.com/en/tos",
    "https://x.com/search?q=homebrew",
    "https://x.com/search-advanced",
    "https://x.com/explore/tabs/for-you",
    "https://x.com/settings/account",
    "https://x.com/i/bookmarks",
    "https://x.com/jack/status/20",
  ])("does not identify %s as a profile", (url) => {
    expect(getTwitterProfileIdFromUrl(url)).toBeNull();
    expect(detectContentType(url)).toBe("twitter");
  });

  it("keeps the post ID of a status link whose handle starts like a route", () => {
    expect(getContentIdForUrl("https://x.com/homebrew/status/20")).toBe("20");
  });
});
