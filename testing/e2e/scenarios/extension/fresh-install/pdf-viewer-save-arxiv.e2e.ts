import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionPdfPromptPageObject } from "../../../page-objects/extension-pdf-prompt-page-object.ts";
import { ViewerPageObject } from "../../../page-objects/viewer-page-object.ts";

// A stable arXiv PDF and its printed title. Runs in fresh-install with an
// isolated account so it cannot collide with signed-in/arxiv/save-and-view-paper.
const PDF_URL = "https://arxiv.org/pdf/2302.13971";
const PAPER_TITLE = "LLaMA: Open and Efficient Foundation Language Models";
const SAVED_PDFS_SQL = `
    select uce.id, ce.type, ce.metadata->>'title' as title
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' = $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

test("an arXiv paper opened with the button on its PDF tab shows in the Memex reader under its title", async ({
  app,
  browser,
  screen,
  extension,
  extensionDb,
  evidence,
  isolatedSignedInExtension: account,
}) => {
  const { serverOrigin } = extension.namespace;
  await browser.goto(PDF_URL);
  await new ExtensionPdfPromptPageObject(screen).open.tap();
  await browser.waitForURL(new RegExp(`^${serverOrigin}/read/`));
  const viewer = new ViewerPageObject(app, screen, browser);
  await expect(viewer.zoomControlsButton).toBeVisible({ timeout: 30_000 });
  expect(
    await extensionDb.query(SAVED_PDFS_SQL, [account.id, PDF_URL]),
  ).toHaveLength(0);
  await evidence.capture(
    "pdf-extension-reader-before-save",
    viewer.savePageButton,
    {
      layout: true,
      measure: { zoom: viewer.zoomControlsButton, back: viewer.backButton },
    },
  );
  await viewer.savePageButton.click();
  // While the reader saves the PDF, the browser asks before it leaves.
  await expect.poll(() => viewer.canLeave(), { timeout: 30_000 }).toBe(true);
  // The reader draws the pages as images, so the paper's own title shows only
  // as the title of the tab. A newly saved PDF has its file name there until
  // the server has read the title and the reader reloads the library entry.
  await expect
    .poll(
      async () => {
        const rows = await extensionDb.query<{
          id: string;
          title: string | null;
        }>(SAVED_PDFS_SQL, [account.id, PDF_URL]);
        const pathname = new URL(await browser.url()).pathname;
        const pdf =
          rows.find((row) => pathname === `/read/${row.id}`) ?? rows[0];
        return (
          pdf && {
            isEntryRoute: pathname === `/read/${pdf.id}`,
            title: pdf.title,
          }
        );
      },
      { timeout: 90_000 },
    )
    .toEqual({ isEntryRoute: true, title: PAPER_TITLE });
  await expect.poll(() => viewer.canLeave(), { timeout: 30_000 }).toBe(true);
  await browser.reload();
  await expect(viewer.zoomControlsButton).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => browser.title()).toBe(PAPER_TITLE);
  await viewer.zoomControlsButton.hover();
  await expect(viewer.savedButton).toBeVisible();
  await evidence.capture(
    "pdf-extension-reader-library-route",
    viewer.savedButton,
    {
      layout: true,
      measure: { zoom: viewer.zoomControlsButton, back: viewer.backButton },
    },
  );
});
