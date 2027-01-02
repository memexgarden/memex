import { describe, expect, it } from "vitest";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import { isImageUrl } from "./is-image-url";

describe("isImageUrl", () => {
  it.each([
    ["https://example.com/photo.JPG", true],
    ["https://example.com/photo.jpg?filename=photo.jpg", true],
    ["https://www.youtube.com/results?search_query=photo.jpg", false],
  ])("answers for %s", (url, expected) => {
    expect(isImageUrl(normalizeUrl(url))).toBe(expected);
  });
});
