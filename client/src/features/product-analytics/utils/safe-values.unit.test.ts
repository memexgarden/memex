import { describe, expect, test } from "vitest";
import {
  getSafeReferrer,
  toSafeHost,
  toSafePageUrl,
  toSafePath,
  toSafeWord,
} from "./safe-values";

describe("addresses", () => {
  test.each([
    ["/", "/"],
    ["/dashboard", "/dashboard"],
    ["/dashboard/settings", "/dashboard/settings"],
    ["/compare/readwise", "/compare/readwise"],
    ["/blog/how-to-save", "/blog/how-to-save"],
    ["/read/https://example.com/secret-article", "/read/:hidden"],
    ["/https://example.com/secret-article", "/:hidden"],
    ["/example.com/secret", "/:hidden"],
    ["/note/8c1d9f0e-1111-4222-8333-444455556666", "/note/:hidden"],
    ["/views/my-secret-view", "/views/:hidden"],
    ["/blog/a/secret", "/:hidden"],
    ["/dashboard/secret/settings", "/dashboard/:hidden"],
  ])("shows %s as %s", (path, shown) => {
    expect(toSafePath(path)).toBe(shown);
  });

  test("drops searches and page positions, and keeps the campaign", () => {
    expect(
      toSafePageUrl(
        "https://memex.garden/dashboard?q=secret+search&utm_source=news#secret",
      ),
    ).toBe("https://memex.garden/dashboard?utm_source=news");
    expect(
      toSafePageUrl(
        "https://memex.garden/?utm_campaign=https://secret.example",
      ),
    ).toBe("https://memex.garden/");
    expect(toSafePageUrl("not an address")).toBe("");
  });

  test.each([
    "https://memex.garden/read/https://a.example/p?utm_campaign=secret",
    "https://memex.garden/https://a.example/p?utm_campaign=secret",
    "https://memex.garden/summarize?url=https://a.example/p?id=1&utm_campaign=secret",
    "https://memex.garden/summarize?url=www.a.example/p&utm_campaign=secret",
  ])("drops the campaign of the address in %s", (url) => {
    expect(toSafePageUrl(url)).not.toContain("secret");
  });

  test("hides the address of a self-hosted server", () => {
    expect(
      toSafePageUrl("https://memex.family-name.example:8443/dashboard?q=a"),
    ).toBe("https://self-hosted/dashboard");
    expect(toSafeHost("memex.family-name.example:8443")).toBe("self-hosted");
    expect(toSafeHost("memex.garden")).toBe("memex.garden");
  });

  test("keeps only the site a visitor came from", () => {
    expect(getSafeReferrer("https://www.google.com/search?q=secret")).toEqual({
      $referrer: "https://www.google.com",
      $referring_domain: "www.google.com",
    });
    expect(getSafeReferrer("")).toEqual({
      $referrer: "$direct",
      $referring_domain: "$direct",
    });
  });
});

test.each([
  ["save-content", "save-content"],
  ["search.runQuery", "search.runQuery"],
  ["person@example.com", ""],
  ["https://secret.example", ""],
  ["8c1d9f0e-1111-4222-8333-444455556666", ""],
  ["Order 123456", ""],
  ["What is “this”?", ""],
  [undefined, ""],
])("keeps the word %s as %s", (value, kept) => {
  expect(toSafeWord(value)).toBe(kept);
});
