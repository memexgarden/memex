import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseHTML } from "linkedom";
import { expect, it } from "vitest";
import { compareBrowserAndFetchedHtml } from "./compare-browser-and-fetched-html";
import { inspectFetchedHtmlIntegrity } from "./inspect-fetched-html-integrity";

// A recorded page of developer.mozilla.org. Its JSON file names the source.
const RECORDED_PAGE = new URL(
  "../../../../../testing/e2e/captures/pages/developer.mozilla.org-40155272e6bfd405b3c9.html.gz",
  import.meta.url,
);
const COPIES = 40;
// A cost that grows with the square of the page takes more than 10 seconds.
const LIMIT_MS = 5_000;

it(
  "checks a page with thousands of paragraphs without a long stop of the server",
  { timeout: LIMIT_MS },
  async () => {
    const { document } = parseHTML(
      gunzipSync(readFileSync(RECORDED_PAGE)).toString("utf8"),
    );
    const paragraphs = Array.from(
      document.querySelectorAll("p"),
      (paragraph) => paragraph.outerHTML,
    ).join("");
    const toPage = (content: string) =>
      `<html><body><main>${content}</main></body></html>`;

    const recorded = await inspectFetchedHtmlIntegrity(toPage(paragraphs));
    const large = await inspectFetchedHtmlIntegrity(
      toPage(paragraphs.repeat(COPIES)),
    );

    expect(recorded.visibleTextWords).toBeGreaterThan(1_000);
    expect(large.visibleTextWords).toBe(recorded.visibleTextWords * COPIES);
  },
);

it.each(["Not found", "<!doctype html>", "<!-- empty -->"])(
  "finds no text in %j, which has no root element",
  async (html) => {
    expect(await inspectFetchedHtmlIntegrity(html)).toMatchObject({
      visibleTextWords: 0,
    });
    expect(
      await compareBrowserAndFetchedHtml({
        browserHtml: "<html><body><p>Feed the starter.</p></body></html>",
        fetchedHtml: html,
      }),
    ).toMatchObject({ score: 0 });
  },
);
