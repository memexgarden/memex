// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { getMemexUrl } from "@/features/core/utils/memex-url-utils";
import {
  PDF_JS_PAGE,
  PDF_PAGE,
  showTestPage,
} from "@/features/core/tests/test-pdf-page";
import {
  OPEN_PDF_MESSAGE,
  type OpenPdfResponse,
} from "@/features/pdf-open-prompt/types";
import { setupOnboardingBackgroundLogic } from "./test-onboarding-background-logic";

const readerOf = (pdfUrl: string) =>
  getMemexUrl(`/read/${encodeURIComponent(pdfUrl)}?contentType=pdf`);

async function setup(
  options?: Parameters<typeof setupOnboardingBackgroundLogic>[0],
) {
  const context = setupOnboardingBackgroundLogic(options);
  await context.logic.initialize();
  return {
    ...context,
    /** The page of tab 9 asks the background to open this PDF. */
    openFromPage: (url: unknown, sender: object = { tab: { id: 9 } }) =>
      new Promise<OpenPdfResponse>((resolve) => {
        const message = { type: OPEN_PDF_MESSAGE, url };
        void context.events.onMessage.emit(message, sender, resolve);
      }),
  };
}

it.each([
  [
    "without a file ending",
    "https://openreview.net/pdf?id=a1#page=2",
    PDF_PAGE,
    "https://openreview.net/pdf?id=a1",
  ],
  [
    "in PDF.js",
    "https://example.com/web/view?file=/a.pdf",
    PDF_JS_PAGE,
    "https://example.com/a.pdf",
  ],
])("opens a PDF tab %s in the reader", async (_name, url, page, pdfUrl) => {
  showTestPage(url, page);
  const { calls, events } = await setup();
  await events.onActionClicked.emit({ id: 9, url });
  expect(calls).toEqual([`navigate 9 ${readerOf(pdfUrl)}`]);
});

it("opens a PDF with a file ending without asking the page", async () => {
  const { calls, events, executeScript } = await setup();
  const url = "https://example.com/paper.pdf#page=4";
  await events.onActionClicked.emit({ id: 9, url });
  expect(calls).toEqual([
    `navigate 9 ${readerOf("https://example.com/paper.pdf")}`,
  ]);
  expect(executeScript).not.toHaveBeenCalled();
});

it("opens the sidebar when the browser allows no look at the page", async () => {
  const { calls, events, executeScript, captureError } = await setup();
  executeScript.mockRejectedValue(
    new Error("The extensions gallery cannot be scripted."),
  );
  const url = "https://chromewebstore.google.com/";
  await events.onActionClicked.emit({ id: 9, url });
  expect(calls).toEqual(["sidebar 9"]);
  expect(captureError).not.toHaveBeenCalled();
});

it.each([getMemexUrl("/dashboard"), "chrome://extensions/", undefined])(
  "opens the sidebar on %s without asking the page",
  async (url) => {
    const { calls, events, executeScript } = await setup();
    await events.onActionClicked.emit({ id: 9, url });
    expect(calls).toEqual(["sidebar 9"]);
    expect(executeScript).not.toHaveBeenCalled();
  },
);

it("opens the PDF of a page that asks for it", async () => {
  const { calls, openFromPage } = await setup();
  expect(await openFromPage("https://openreview.net/pdf?id=a1")).toEqual({
    status: "success",
  });
  expect(calls).toEqual([
    `navigate 9 ${readerOf("https://openreview.net/pdf?id=a1")}`,
  ]);
});

it("opens the login page when a signed-out user asks for a PDF", async () => {
  const { calls, openFromPage } = await setup({ signedIn: false });
  expect(await openFromPage("https://example.com/a.pdf")).toEqual({
    status: "success",
  });
  expect(calls).toEqual([`open ${getMemexUrl("/auth")}`]);
});

it.each([
  ["a script address", "javascript:alert(1)", undefined],
  ["a local file", "file:///home/me/a.pdf", undefined],
  ["no address", undefined, undefined],
  ["no tab", "https://example.com/a.pdf", {}],
])("opens nothing for a message with %s", async (_name, url, sender) => {
  const { calls, openFromPage } = await setup();
  expect(await openFromPage(url, sender)).toEqual({
    status: "error",
    message: "Memex cannot open this PDF.",
  });
  expect(calls).toEqual([]);
});

it("shows no technical message when the browser cannot open the PDF", async () => {
  const { captureError, openFromPage, webExtAPIs } = await setup();
  const failure = new Error("No tab with id: 9.");
  vi.spyOn(webExtAPIs.tabs, "update").mockRejectedValue(failure);
  expect(await openFromPage("https://example.com/a.pdf")).toEqual({
    status: "error",
    message: "Memex could not open this PDF. Try again.",
  });
  expect(captureError).toHaveBeenCalledWith(failure, expect.anything());
});
