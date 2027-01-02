import { expect, it, onTestFinished, vi } from "vitest";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { FacebookContentScriptLogic } from "./facebook-content-script-logic";

const REEL = `
  <main>
    <div id="controls">
      <div role="button" aria-label="Like"></div>
      <div role="button" aria-label="React"></div>
    </div>
    <video></video>
    <div role="button" aria-label="More options"></div>
    <div role="menuitem"><span>Save reel</span></div>
  </main>
  <article><div role="button" aria-label="Like" id="comment"></div></article>`;

const press = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!.click();
const pressLike = () => press('#controls [aria-label="Like"]');

const openPage = (url: string) =>
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);

async function setupSite({
  url = "https://www.facebook.com/reel/123",
  settings = null,
}: { url?: string; settings?: unknown } = {}) {
  const site = await setupStandbyPage({
    url,
    html: REEL,
    // The runtime of the tests has only some of the classes of the browser.
    prepare: () => vi.stubGlobal("Element", window.Element),
  });
  await site.waitForAnswer();
  // The code of the buttons loads beside the answer.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(site.starts).toHaveLength(0);
  const saveFacebookReelFromFeed = vi.fn().mockResolvedValue({ id: "row-1" });
  return {
    ...site,
    saveFacebookReelFromFeed,
    startLogic: async () => {
      const logic = new FacebookContentScriptLogic({
        window,
        document,
        readSaveAccount: createPageStateAccountReader(() => ({ id: "user-1" })),
        bgModules: {
          settings: { getSettingsForSettingsRoute: async () => settings },
          pageInteractions: { saveFacebookReelFromFeed },
          errorHandling: { events: { emitDetached: vi.fn() } },
        },
        siteButtons: site.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof FacebookContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return logic;
    },
  };
}

it("saves a like and a bookmark from before the app once, for their reel", async () => {
  const site = await setupSite();
  press("#comment");
  press('[role="menuitem"]');
  expect(site.starts).toHaveLength(0);

  pressLike();
  pressLike();
  press('[aria-label="More options"]');
  press('[role="menuitem"]');
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);

  openPage("https://www.facebook.com/reel/456");
  document.body.innerHTML = "";
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.saveFacebookReelFromFeed.mock.calls).toEqual([
      [
        {
          url: "https://www.facebook.com/reel/123",
          saveType: "like",
          expectedUserId: "user-1",
        },
      ],
      [
        {
          url: "https://www.facebook.com/reel/123",
          saveType: "bookmark",
          expectedUserId: "user-1",
        },
      ],
    ]),
  );
});

it("hears a reel that opens without a new page load", async () => {
  const site = await setupSite({ url: "https://www.facebook.com/" });
  pressLike();
  expect(site.starts).toHaveLength(0);
  openPage("https://www.facebook.com/reel/456");
  pressLike();
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
});

it("tells that the app failed to load, and saves at the next try", async () => {
  const site = await setupSite();
  pressLike();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(getNotice()?.textContent).toContain("Memex could not load."),
  );
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.saveFacebookReelFromFeed).toHaveBeenCalledTimes(1),
  );
});

it("stops with the Logic that answers it", async () => {
  const site = await setupSite();
  const logic = await site.startLogic();
  await logic.cleanup();
  pressLike();
  await new Promise((resolve) => setTimeout(resolve));
  expect(site.saveFacebookReelFromFeed).not.toHaveBeenCalled();
});

it("stops with the standby", async () => {
  const site = await setupSite();
  site.remove();
  pressLike();
  expect(site.starts).toHaveLength(0);
});
