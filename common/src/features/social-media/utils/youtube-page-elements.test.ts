import { describe, expect, it } from "vitest";
import {
  findMissingYoutubeElements,
  YOUTUBE_PAGE_ELEMENTS,
  YOUTUBE_WATCH_ELEMENTS,
} from "./youtube-page-elements";

const pageWithout = (...missing: string[]) => ({
  querySelector: (selector: string) =>
    missing.includes(selector) ? null : ({} as Element),
});

describe("findMissingYoutubeElements", () => {
  it("names each element that YouTube no longer has", () => {
    const page = pageWithout(
      YOUTUBE_PAGE_ELEMENTS.playerLeftControls,
      YOUTUBE_PAGE_ELEMENTS.watchTitle,
    );
    expect(findMissingYoutubeElements(page, YOUTUBE_WATCH_ELEMENTS)).toEqual([
      "playerLeftControls",
      "watchTitle",
    ]);
  });

  it("names nothing on a page that has them all", () => {
    expect(
      findMissingYoutubeElements(pageWithout(), YOUTUBE_WATCH_ELEMENTS),
    ).toEqual([]);
  });
});
