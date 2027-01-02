// @vitest-environment happy-dom
/** The start script on pages with a PDF, with the real button that it loads. */
import { resolve } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { installExpectedConsoleCallTracker } from "@app/common/features/core/utils/expected-console";
import { getMemexUrl } from "@/features/core/utils/memex-url-utils";
import {
  PDF_JS_PAGE,
  PDF_PAGE,
  showTestPage,
} from "@/features/core/tests/test-pdf-page";
import { WAKE_CHECK_MESSAGE } from "@/features/in-page-ui/utils/wake-check-message";
import { OPEN_PDF_MESSAGE } from "@/features/pdf-open-prompt/types";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

/** The browser serves these files of the build. Here the source takes its place. */
const FILES: Record<string, string> = {
  "content-script-chunks/pdf-open-prompt.js": resolve(
    __dirname,
    "content-script-pdf-prompt.tsx",
  ),
  // The Memex pages load the in-page UI, which these tests do not need.
  "content-script-ui.js":
    "data:text/javascript,export const startContentScript = async () => {}",
};
const host = globalThis as Partial<Record<"__memex_cleanup", () => void>>;

afterEach(() => vi.unstubAllGlobals());

const getPrompt = () =>
  document.getElementById("memex-pdf-open-prompt-host")?.shadowRoot ?? null;

const getButton = (label: string) =>
  [...(getPrompt()?.querySelectorAll("button") ?? [])].find(
    (button) =>
      (button.getAttribute("aria-label") ?? button.textContent) === label,
  );

async function startOnPage(...page: Parameters<typeof showTestPage>) {
  showTestPage(...page);
  const { runtime } = installFakeChromeRuntime();
  const opened: unknown[] = [];
  vi.stubGlobal("chrome", {
    runtime: Object.assign(runtime, {
      id: "memex",
      getURL: (file: string) => FILES[file] ?? file,
      sendMessage: async (message: { type: string; url: string }) => {
        if (message.type === OPEN_PDF_MESSAGE) {
          opened.push(message.url);
          return { status: "success" };
        }
        if (message.type === WAKE_CHECK_MESSAGE) {
          return { plan: { kind: "signed-out" }, page: null };
        }
        return undefined;
      },
    }),
    storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  });
  vi.resetModules();
  await import("./content-script");
  onTestFinished(() => host.__memex_cleanup?.());
  return { opened };
}

it("offers the reader on a PDF tab, and opens the PDF there", async () => {
  const { opened } = await startOnPage(
    "https://openreview.net/pdf?id=a1#page=2",
    PDF_PAGE,
  );
  await vi.waitFor(() => expect(getButton("Open in Memex")).toBeDefined());
  const click = new MouseEvent("click", { bubbles: true, composed: true });
  Object.defineProperty(click, "isTrusted", { value: true });
  getButton("Open in Memex")!.dispatchEvent(click);
  await vi.waitFor(() =>
    expect(opened).toEqual(["https://openreview.net/pdf?id=a1"]),
  );
});

it("offers the file of a PDF.js page until somebody closes the offer", async () => {
  await startOnPage("https://example.com/web/open?file=/a.pdf", PDF_JS_PAGE);
  await vi.waitFor(() => expect(getButton("Close")).toBeDefined());
  getButton("Close")!.click();
  await vi.waitFor(() => expect(getPrompt()).toBeNull());
});

it("takes the offer away with the start script", async () => {
  await startOnPage("https://example.com/paper.pdf", PDF_PAGE);
  await vi.waitFor(() => expect(getPrompt()).not.toBeNull());
  host.__memex_cleanup!();
  await vi.waitFor(() => expect(getPrompt()).toBeNull());
});

it("leaves nothing on a page that may not use storage", async () => {
  const readStorage = vi
    .spyOn(window, "sessionStorage", "get")
    .mockImplementation(() => {
      throw new DOMException("Access is denied", "SecurityError");
    });
  const errors = installExpectedConsoleCallTracker([
    { id: "failed", messageIncludes: "The content script failed" },
  ]);
  onTestFinished(() => {
    readStorage.mockRestore();
    errors.restore();
  });
  await startOnPage("https://example.com/paper.pdf", PDF_PAGE);
  await vi.waitFor(() => expect(errors.getCallCount("failed")).toBe(1));
  expect(document.getElementById("memex-pdf-open-prompt-host")).toBeNull();
});

it.each([
  ["a page without a PDF", "https://example.com/article", {}],
  ["the Memex reader", getMemexUrl("/read/a?file=/a.pdf"), PDF_JS_PAGE],
  ["a PDF of Memex", getMemexUrl("/files/a.pdf"), PDF_PAGE],
])("offers nothing on %s", async (_name, url, page) => {
  await startOnPage(url, page);
  await vi.dynamicImportSettled();
  await new Promise((done) => setTimeout(done, 50));
  expect(getPrompt()).toBeNull();
});
