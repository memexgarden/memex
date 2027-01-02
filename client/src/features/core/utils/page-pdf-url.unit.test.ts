// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { isBrowserPdfViewer, readPagePdfUrl } from "./page-pdf-url";
import { PDF_JS_PAGE, PDF_PAGE, showTestPage } from "../tests/test-pdf-page";

it.each([
  ["https://example.com/paper.pdf#page=3", "https://example.com/paper.pdf"],
  ["https://arxiv.org/pdf/1706.03762", "https://arxiv.org/pdf/1706.03762"],
  ["https://openreview.net/pdf?id=a1", "https://openreview.net/pdf?id=a1"],
])("finds the PDF that the browser shows at %s", (page, pdf) => {
  showTestPage(page, PDF_PAGE);
  expect(readPagePdfUrl()).toBe(pdf);
  expect(isBrowserPdfViewer()).toBe(true);
});

it.each([
  ["/papers/a.pdf", "https://example.com/papers/a.pdf"],
  ["../a.pdf#page=2", "https://example.com/a.pdf"],
  ["https://cdn.example.org/get?id=4", "https://cdn.example.org/get?id=4"],
])("finds the file %s of a PDF.js page", (file, pdf) => {
  const address = `https://example.com/web/open?file=${encodeURIComponent(file)}`;
  showTestPage(address, PDF_JS_PAGE);
  expect(readPagePdfUrl()).toBe(pdf);
  expect(isBrowserPdfViewer()).toBe(false);
});

it.each([
  ["an article", "https://example.com/article", {}],
  ["a web page about a PDF", "https://example.com/paper.pdf", {}],
  ["a file parameter", "https://example.com/edit?file=/a.pdf", {}],
  ["another viewer", "https://example.com/viewer?file=/a.pdf", {}],
  [
    "a viewer without a file",
    "https://example.com/web/viewer.html",
    PDF_JS_PAGE,
  ],
  ["an empty file", "https://example.com/viewer.html?file=", PDF_JS_PAGE],
  ["a local file", "https://example.com/v?file=blob:https://a/b", PDF_JS_PAGE],
  ["a broken address", "https://example.com/v?file=http://", PDF_JS_PAGE],
])("finds no PDF on a page with %s", (_name, address, page) => {
  showTestPage(address, page);
  expect(readPagePdfUrl()).toBeNull();
});

it("works in a tab that gets only its source", () => {
  showTestPage("https://example.com/v?file=/a.pdf", PDF_JS_PAGE);
  const injected = new Function(`return (${readPagePdfUrl.toString()})()`);
  expect(injected()).toBe("https://example.com/a.pdf");
});
