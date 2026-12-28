import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionPdfPromptPageObject } from "../../../page-objects/extension-pdf-prompt-page-object.ts";
import { ViewerPageObject } from "../../../page-objects/viewer-page-object.ts";

// A stable arXiv PDF.
const PDF_URL = "https://arxiv.org/pdf/2302.13971";
// No other scenario of the shared profile saves this one.
const TAB_PDF_URL =
  "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";
const SAVED_PDFS_SQL = `
    select uce.id, ce.type, ce.metadata->>'title' as title
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' = $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

test("a PDF opened through the extension viewer link shows in the Memex reader", async ({
  app,
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  // options.html#viewer is where the extension sends PDFs.
  await extension.openPage(browser, `options.html#viewer?url=${PDF_URL}`);
  await browser.waitForURL(
    new RegExp(`^${extension.namespace.serverOrigin}/read/`),
  );
  const viewer = new ViewerPageObject(app, screen, browser);
  await expect(viewer.zoomControlsButton).toBeVisible({ timeout: 30_000 });
  // The reader draws the pages as images, so the paper's own title shows only
  // as the title of the tab. A newly saved PDF has its file name there until
  // the server has read the title.
  await expect
    .poll(
      async () => {
        // While the reader saves the PDF, the browser asks before it leaves.
        await expect.poll(() => viewer.canLeave()).toBe(true);
        await browser.reload();
        await expect(viewer.zoomControlsButton).toBeVisible();
        return browser.title();
      },
      { timeout: 90_000, interval: 5_000 },
    )
    .toBe("LLaMA: Open and Efficient Foundation Language Models");
});

test("the button on a PDF tab opens the PDF in the Memex reader", async ({
  app,
  browser,
  screen,
  evidence,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const params = [signedInExtension.id, TAB_PDF_URL];
  expect(await extensionDb.query(SAVED_PDFS_SQL, params)).toHaveLength(0);
  const prompt = new ExtensionPdfPromptPageObject(screen);
  await browser.goto(TAB_PDF_URL);
  await expect(prompt.open).toBeVisible();
  await evidence.capture("pdf-open-prompt", prompt.group);

  await prompt.close.tap();
  await expect(prompt.open).toHaveCount(0);

  await browser.reload();
  await prompt.open.tap();
  await browser.waitForURL(
    new RegExp(`^${extension.namespace.serverOrigin}/read/`),
  );
  await expect
    .poll(
      async () => {
        const [pdf] = await extensionDb.query<{
          id: string;
          type: string;
          title: string;
        }>(SAVED_PDFS_SQL, params);
        const url = await browser.url();
        return (
          pdf && {
            type: pdf.type,
            isShown: url.endsWith(`/read/${pdf.id}`),
            hasTitle: (await browser.title()) === pdf.title,
          }
        );
      },
      { timeout: 60_000 },
    )
    .toEqual({ type: "pdf", isShown: true, hasTitle: true });
  await expect(
    new ViewerPageObject(app, screen, browser).drawnPage,
  ).toBeVisible();
});
