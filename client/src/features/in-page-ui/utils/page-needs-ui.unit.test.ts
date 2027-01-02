import { describe, expect, it } from "vitest";
import { getSiteButtonsIds } from "@/features/core/live/site-buttons/site-buttons-pages";
import {
  pageNeedsFullUi,
  pageNeedsSiteShell,
  pageNeedsUi,
  pageRunsSiteShell,
} from "./page-needs-ui";

function fakePage(href: string, extra?: { modelContext?: unknown }) {
  const url = new URL(href);
  return {
    location: {
      href: url.href,
      hostname: url.hostname,
      pathname: url.pathname,
      protocol: url.protocol,
    } as Location,
    document: (extra ?? {}) as Document,
  };
}

describe("pageNeedsSiteShell / pageNeedsFullUi", () => {
  it.each([
    "https://www.youtube.com/",
    "https://www.youtube.com/results?search_query=memex",
    "https://www.youtube.com/feed/subscriptions",
    "https://www.youtube.com/@channel",
    "https://www.youtube.com/watchdog",
    "https://www.youtube.com/shortstory",
    "https://arxiv.org/",
    "https://arxiv.org/abstract",
    "https://arxiv.org/listing",
    "https://arxiv.org/pdf/2302.13971",
    "https://example.com/article",
  ])("keeps %s on standby (neither site shell nor full UI)", (href) => {
    const page = fakePage(href);
    expect(pageNeedsSiteShell(page)).toBe(false);
    expect(pageNeedsFullUi(page)).toBe(false);
    expect(pageNeedsUi(page)).toBe(false);
    expect(getSiteButtonsIds(page.location)).toEqual([]);
    expect(pageRunsSiteShell(page)).toBe(false);
  });

  it.each([
    ["https://arxiv.org/abs/2302.13971", ["arxiv"]],
    ["https://arxiv.org/list/cs.AI/recent", ["arxiv"]],
    [
      "https://www.instagram.com/reel/abc/",
      ["instagram", "instagramVideo", "video"],
    ],
    ["https://www.linkedin.com/feed/", ["linkedin", "video"]],
    ["https://www.facebook.com/reel/123/", ["facebook", "video"]],
    ["https://www.facebook.com/", ["facebook", "video"]],
    ["https://www.reddit.com/r/programming/", ["reddit", "video"]],
    ["https://www.tiktok.com/@user/video/123", ["tiktok", "video"]],
    ["https://x.com/home", ["xInteractions", "xVideo"]],
    ["https://twitter.com/user/status/1", ["xInteractions", "xVideo"]],
  ])(
    "keeps %s on standby with its buttons, and uses the shell",
    (href, ids) => {
      const page = fakePage(href);
      expect(getSiteButtonsIds(page.location)).toEqual(ids);
      expect(pageNeedsUi(page)).toBe(false);
      expect(pageRunsSiteShell(page)).toBe(true);
    },
  );

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/abc123",
    "https://youtu.be/dQw4w9WgXcQ",
  ])("routes %s to the slim site shell", (href) => {
    const page = fakePage(href);
    expect(pageNeedsSiteShell(page)).toBe(true);
    expect(pageNeedsFullUi(page)).toBe(false);
    expect(pageNeedsUi(page)).toBe(true);
  });

  it.each([
    "https://memex.garden/dashboard",
    "https://read.amazon.com/notebook",
  ])("routes %s to the full UI", (href) => {
    const page = fakePage(href);
    expect(pageNeedsFullUi(page)).toBe(true);
    expect(pageNeedsUi(page)).toBe(true);
  });

  it("routes pages with document.modelContext to the full UI", () => {
    const page = fakePage("https://example.com/app", { modelContext: {} });
    expect(pageNeedsFullUi(page)).toBe(true);
  });
});
