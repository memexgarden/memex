import { expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { setupStandbyPage } from "@/features/in-page-ui/ui/standby/test-standby-page";
import { startContentScript } from "./content-script-ui";
import { serveBackground, stubPageGlobals } from "./test-site-shell-page";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

/** An idle tab whose next use starts the full UI, without the small app. */
async function setupDirectPage(url: string, html: string) {
  const app = await setupStandbyPage({ url, html, prepare: stubPageGlobals });
  serveBackground(app);
  await app.waitForAnswer();
  expect(app.starts).toHaveLength(0);
  // The page offers to take tools from extensions, later than it loaded.
  Object.assign(document, { modelContext: { registerTool: vi.fn() } });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "modelContext");
  });
  return {
    ...app,
    startUi: async () => {
      expect(app.starts).toMatchObject([{ app: "full-ui" }]);
      const page = globalThis as Partial<Record<"__memex_cleanup", () => void>>;
      onTestFinished(async () => {
        page.__memex_cleanup?.();
        // React ends its work in later tasks, and it needs the window for it.
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      const pageCalls = { addListener: vi.fn(), removeListener: vi.fn() };
      await startContentScript({
        ...app.starts[0].handoff,
        // The fake Chrome would give the page its own calls.
        runtimeEvents: {
          onConnect: pageCalls,
          onMessage: app.runtime.onMessage,
        } as never,
      });
    },
  };
}

it("opens the menu once for a press on a video from before the full UI", async () => {
  const page = await setupDirectPage(
    "https://www.tiktok.com/@memex/video/7234567890123456789",
    "<video></video>",
  );
  const findButtons = () => document.querySelectorAll(".memex-video-overlay");
  await vi.waitFor(() => expect(findButtons()).toHaveLength(1));
  const [overlay] = findButtons();
  const button = overlay.shadowRoot!.querySelector("button")!;
  button.click();
  expect(button.getAttribute("aria-busy")).toBe("true");
  const emit = vi.spyOn(EventEmitter.prototype, "emitDetached");

  await page.startUi();
  await vi.waitFor(() => expect(button.hasAttribute("aria-busy")).toBe(false), {
    timeout: 10_000,
  });
  expect([...findButtons()]).toEqual([overlay]);
  const menuRequests = emit.mock.calls.filter(
    ([event]) =>
      (event as { type?: string }).type === "videoActionMenuRequested",
  );
  expect(menuRequests).toMatchObject([[{ targetElement: overlay }]]);
});

it("saves the paper once for a press from before the full UI", async () => {
  const page = await setupDirectPage(
    "https://arxiv.org/abs/2401.00001",
    '<ul><li><a class="abs-button download-pdf" href="/pdf/2401.00001">View PDF</a></li></ul>',
  );
  const findButtons = () =>
    document.querySelectorAll<HTMLElement>(".memex-arxiv-save-button");
  await vi.waitFor(() => expect(findButtons()).toHaveLength(1));
  const [button] = findButtons();
  const saves: unknown[] = [];
  page.cloud.setMockResponse("save-content-entity", async (input: unknown) => {
    saves.push(input);
    return { ok: true, processingRequestId: crypto.randomUUID() };
  });
  button.click();
  await page.startUi();
  await vi.waitFor(() => expect(saves).toHaveLength(1), { timeout: 10_000 });
  expect([...findButtons()]).toEqual([button]);
});
