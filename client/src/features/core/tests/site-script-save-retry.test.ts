import { expect, it, onTestFinished } from "vitest";
import { newPdf } from "@/features/global-ui-state/ui/test-fixtures/test-pdf";
import { ArxivContentScriptLogic } from "@/features/arxiv/ui/arxiv-content-script-logic";
import { FacebookContentScriptLogic } from "@/features/facebook/ui/facebook-content-script-logic";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  answerOutside,
  runOnTestServer,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { FACEBOOK_REEL, REEL_PAGE } from "./test-site-pages";
import { setupSiteScriptPage } from "./test-site-script-page";

runOnTestServer();

const ARXIV_PDF = "https://arxiv.org/pdf/2401.00001";
const ARXIV_PAGE =
  '<ul><li><a class="abs-button download-pdf" href="/pdf/2401.00001">View PDF</a></li></ul>';
const REEL_MENU = `
  <div role="button" aria-label="More options"></div>
  <div role="menuitem"><span>Save reel</span></div>`;

const click = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!.click();
/** Lets a wrong second request arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

/** A page whose script saves on the real server. Each save waits for the test. */
async function openSite(url: string, html: string) {
  const { app, siteDeps } = await setupSiteScriptPage(url, html);
  const server = watchCloudCalls(app);
  const saves = server.holdEach("save-content-entity");
  return {
    ...app,
    siteDeps,
    saves,
    stored: () => server.saved(app.firstUser.id),
    /** The tags that the library has on each saved content. */
    storedTags: async () => {
      const { rows } = await app.sql.query<{ special_type: string }>(
        `select tag.special_type
           from public.user_content_entity_tags tagged
           join public.user_tags tag on tag.id = tagged.tag_id
          where tagged.user_id = $1 order by tag.special_type::text`,
        [app.firstUser.id],
      );
      return rows.map((row) => row.special_type);
    },
  };
}

it("stores an arXiv paper one time after a failed save and a retry", async () => {
  const app = await openSite("https://arxiv.org/abs/2401.00001", ARXIV_PAGE);
  await answerOutside({
    address: ARXIV_PDF,
    body: await newPdf(),
    contentType: "application/pdf",
  });
  const logic = new ArxivContentScriptLogic(app.siteDeps);
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const save = ".memex-arxiv-save-button";
  const button = document.querySelector<HTMLElement>(save)!;

  click(save);
  click(save);
  expect(button.getAttribute("aria-busy")).toBe("true");
  const failing = await app.saves.next();
  await settle();
  expect(app.saves.requests).toHaveLength(1);
  failing.fail(new TypeError("Failed to fetch"));
  await expect.poll(() => button.hasAttribute("aria-busy")).toBe(false);
  expect(button.textContent).toBe("Save failed. Try again");
  expect(app.capturedErrors).toMatchObject([
    { options: { context: "arxiv-save-pdf", errorClass: "yellow" } },
  ]);
  expect(await app.stored()).toEqual([]);

  app.saves.stop();
  click(save);

  await expect
    .poll(() => button.hasAttribute("aria-busy"), { timeout: 15_000 })
    .toBe(false);
  expect(button.textContent).toBe("Saved to Memex");
  expect(await app.stored()).toMatchObject([
    { type: "pdf", metadata: { url: ARXIV_PDF } },
  ]);
}, 40_000);

it("stores the bookmark of a reel whose like fails, and the like after a retry", async () => {
  const app = await openSite(
    FACEBOOK_REEL,
    REEL_PAGE.replace("</main>", `${REEL_MENU}</main>`),
  );
  const logic = new FacebookContentScriptLogic(app.siteDeps);
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const like = () => click('[aria-label="Like"]');
  const bookmark = () => {
    click('[aria-label="More options"]');
    click('[role="menuitem"]');
  };

  like();
  const likeSave = await app.saves.next(0);
  bookmark();
  const bookmarkSave = await app.saves.next(1);
  like();
  bookmark();
  // The saves go on while the script is stopped.
  await logic.cleanup();
  await logic.initialize();
  like();
  await settle();
  expect(app.saves.requests).toHaveLength(2);

  likeSave.fail(new TypeError("Failed to fetch"));
  bookmarkSave.release();
  await expect.poll(app.storedTags, { timeout: 15_000 }).toEqual(["bookmark"]);
  expect(app.capturedErrors).toMatchObject([
    { options: { context: "cs-facebook-reel-save" } },
  ]);

  app.saves.stop();
  like();

  await expect
    .poll(app.storedTags, { timeout: 15_000 })
    .toEqual(["bookmark", "like"]);
  expect(await app.stored()).toHaveLength(1);
}, 40_000);
