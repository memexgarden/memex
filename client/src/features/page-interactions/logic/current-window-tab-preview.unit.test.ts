import { expect, it, vi } from "vitest";
import { PageInteractionsService } from "../services/page-interactions-service";
import type { OperationContext } from "../utils/operation-context";
import { getCurrentWindowTabImportPreview } from "../utils/page-actions";

const CALLING_TAB_ID = 7;

/** The real service on the tabs of one browser window. */
function previewOf(tabs: Partial<chrome.tabs.Tab>[]) {
  const query = vi.fn(async () => tabs);
  const pageInteractions = new PageInteractionsService({
    webExtAPIs: { tabs: { get: async () => ({ windowId: 3 }), query } },
    contentScriptRpcClient: vi.fn(),
    logger: { error: vi.fn() },
  } as never);
  const preview = getCurrentWindowTabImportPreview({
    deps: { services: { pageInteractions } },
    getCallingTabId: () => CALLING_TAB_ID,
  } as unknown as OperationContext);
  return { preview, query };
}

it("offers the http and https tabs of the window of the calling tab", async () => {
  const { preview, query } = previewOf([
    {
      id: 1,
      title: " A page ",
      url: "https://example.com/a",
      favIconUrl: "https://example.com/icon.png",
    },
    { id: 2, title: " ", url: "http://example.com/b" },
  ]);
  expect(await preview).toEqual({
    supportedTabs: [
      {
        tabId: 1,
        title: "A page",
        url: "https://example.com/a",
        faviconUrl: "https://example.com/icon.png",
      },
      { tabId: 2, title: "http://example.com/b", url: "http://example.com/b" },
    ],
    unsupportedTabs: [],
  });
  expect(query).toHaveBeenCalledExactlyOnceWith({ windowId: 3 });
});

it.each([
  [undefined, "This tab has no URL to import."],
  ["  ", "This tab has no URL to import."],
  ["chrome://settings", "Browser pages cannot be imported."],
  ["about:blank", "Browser pages cannot be imported."],
  ["chrome-extension://abc/a.html", "Extension pages cannot be imported."],
  ["file:///a.pdf", "Local files cannot be imported."],
  ["not a url", "This tab URL is invalid."],
  ["ftp://example.com/a", "Only http and https pages can be imported."],
])(
  "says why the tab with address %j cannot be imported",
  async (url, reason) => {
    const { supportedTabs, unsupportedTabs } = await previewOf([
      { id: 1, title: "Tab", url },
    ]).preview;
    expect(supportedTabs).toEqual([]);
    expect(unsupportedTabs).toMatchObject([{ tabId: 1, title: "Tab", reason }]);
  },
);

it("does not offer a tab without a browser tab id", async () => {
  const { supportedTabs, unsupportedTabs } = await previewOf([
    { url: "https://example.com/a" },
  ]).preview;
  expect(supportedTabs).toEqual([]);
  expect(unsupportedTabs).toEqual([
    {
      title: "https://example.com/a",
      url: "https://example.com/a",
      reason: "This tab has no browser tab id.",
    },
  ]);
});
