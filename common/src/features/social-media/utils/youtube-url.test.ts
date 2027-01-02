import { describe, expect, it } from "vitest";
import {
  detectContentType,
  getContentIdForUrl,
} from "@app/common/features/core/utils/content/content-entity-utils";
import {
  extractYoutubeChannelIdentifierFromUrl,
  extractYoutubeChannelIdFromUrl,
} from "./youtube-url";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";

const CHANNEL_ID = "UC_x5XG1OV2P6uZZ5FSM9Ttw";

describe("YouTube channel URLs", () => {
  it.each([
    ["https://www.youtube.com/@日本語", "@日本語"],
    ["https://www.youtube.com/@%E6%97%A5%E6%9C%AC%E8%AA%9E", "@日本語"],
    [
      "https://www.youtube.com/%40%E6%97%A5%E6%9C%AC%E8%AA%9E/videos",
      "@日本語",
    ],
    ["https://www.youtube.com/@हिन्दी", "@हिन्दी"],
    [
      "https://www.youtube.com/@Google_Developers-1.0",
      "@Google_Developers-1.0",
    ],
    ["https://www.youtube.com/@GoogleDevelopers", "@GoogleDevelopers"],
    ["//www.youtube.com/@GoogleDevelopers", "@GoogleDevelopers"],
    ["youtube.com/@GoogleDevelopers", "@GoogleDevelopers"],
    [`https://www.youtube.com/channel/${CHANNEL_ID}`, CHANNEL_ID],
    [`//www.youtube.com/channel/${CHANNEL_ID}`, CHANNEL_ID],
    [`youtube.com/channel/${CHANNEL_ID}`, CHANNEL_ID],
  ])("identifies %s as the channel %s", (url, id) => {
    expect(detectContentType(url)).toBe("youtubeChannel");
    expect(getContentIdForUrl(url)).toBe(id);
  });

  it("accepts a bare international handle", () => {
    expect(extractYoutubeChannelIdentifierFromUrl(" @日本語 ")).toBe("@日本語");
  });

  it("reads the channel ID of a feed link without a scheme", () => {
    expect(
      extractYoutubeChannelIdFromUrl(
        `youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`,
      ),
    ).toBe(CHANNEL_ID);
  });

  it.each([
    ["an incomplete escape", "https://www.youtube.com/@%E6%97"],
    ["an invalid escape", "https://www.youtube.com/@name%ZZ"],
    ["a double escape", "https://www.youtube.com/@%25E6%2597%25A5"],
    ["an escaped slash", "https://www.youtube.com/@name%2Fvideos"],
    ["an escaped space", "https://www.youtube.com/@na%20me"],
    ["another host", "example.com/@GoogleDevelopers"],
  ])("rejects a handle with %s", (_reason, url) => {
    expect(extractYoutubeChannelIdentifierFromUrl(url)).toBeUndefined();
  });

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
  ])("keeps the video type and ID of %s", (url) => {
    expect(detectContentType(url)).toBe("youtube");
    expect(getContentIdForUrl(url)).toBe("dQw4w9WgXcQ");
  });
});

describe("YouTube pages without a video", () => {
  const PAGES = [
    "https://www.youtube.com/",
    "https://music.youtube.com/",
    "https://music.youtube.com/library/playlists",
    "https://www.youtube.com/feed/library",
    "https://www.youtube.com/feed/history",
    "https://www.youtube.com/c/MoneyMacro",
    "https://www.youtube.com/playlist?list=PLs62Lu7fzw05Wz36dP5fNbm73fjtHHx4A",
    "https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf",
    "https://www.youtube.com/results?search_query=lofi",
    "https://www.youtube.com/results?search_query=jazz",
    "https://www.youtube.com/results?search_query=jazz&sp=EgIQAw%253D%253D",
    "https://www.youtube.com/feed/history?query=lofi",
    "https://www.youtube.com/feed/history?query=jazz",
    "https://music.youtube.com/search?q=lofi",
    "https://music.youtube.com/search?q=jazz",
  ];

  it.each(PAGES)("treats %s as a normal page", (url) => {
    expect(detectContentType(url)).toBe("web");
  });

  it("gives each page an ID of its own", () => {
    expect(new Set(PAGES.map(getContentIdForUrl)).size).toBe(PAGES.length);
  });

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL&index=27",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM",
    "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/watch/dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?t=30",
  ])("keeps one address for the video %s", (url) => {
    expect(detectContentType(url)).toBe("youtube");
    expect(normalizeUrl(url)).toBe("youtube.com/watch?v=dQw4w9WgXcQ");
  });
});
