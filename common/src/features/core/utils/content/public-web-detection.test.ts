import { describe, expect, it } from "vitest";
import { classifyPublicWebContent } from "./public-web-detection";

const pageUrl = "https://example.com/docs/status";
const scopeOf = (head: string) =>
  classifyPublicWebContent({
    pageUrl,
    html: `<html><head>${head}</head><body>Text</body></html>`,
  }).scope;

describe("classifyPublicWebContent", () => {
  it.each(["property", "name"])(
    "shares a page with Open Graph tags that use the %s attribute",
    (attribute) => {
      expect(scopeOf(`<meta ${attribute}="og:title" content="Status">`)).toBe(
        "shared-public-web",
      );
    },
  );

  it("keeps a page private when it has other meta names only", () => {
    expect(scopeOf('<meta name="description" content="og:title">')).toBe(
      "user-scoped-web",
    );
  });

  it("keeps a page private when its robots tag forbids it", () => {
    expect(
      scopeOf(
        '<meta name="robots" content="noindex, nofollow"><meta name="og:title" content="Status">',
      ),
    ).toBe("user-scoped-web");
  });
});
