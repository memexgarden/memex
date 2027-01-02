import { randomUUID } from "node:crypto";
import { NotesSidebarPageObject } from "../../../page-objects/notes-sidebar-page-object.ts";
import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionPdfPromptPageObject } from "../../../page-objects/extension-pdf-prompt-page-object.ts";
import { ViewerPageObject } from "../../../page-objects/viewer-page-object.ts";

// No other scenario of the shared profile saves this one.
const TAB_PDF_URL =
  "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";
const SAVED_PDFS_SQL = `
    select uce.id, ce.type, ce.metadata->>'title' as title
    from user_content_entities uce
    join content_entities ce on ce.id = uce.content_id
    where uce.user_id = $1 and ce.metadata->>'url' = $2
      and coalesce(ce.metadata->>'unsaved', 'false') <> 'true'`;

const PDF_PROCESSING = `select r.id from content_processing_requests r
 join content_entities page on page.id=r.content_entity_id
 where r.user_id=$1 and page.type='pdf' and page.metadata->>'url'=$2
 and r.fetch_status='completed' and r.source='save-content-entity'`;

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
  const viewer = new ViewerPageObject(app, screen, browser);
  await expect(viewer.drawnPage).toBeVisible({ timeout: 30_000 });
  expect(await extensionDb.query(SAVED_PDFS_SQL, params)).toHaveLength(0);
  const notes = new NotesSidebarPageObject(screen);
  const text = randomUUID().slice(0, 8);
  await viewer.savePageButton.click();
  await notes.writeNewNote(text);
  await notes.saveNote();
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
  await expect
    .poll(() => extensionDb.query(STORED_NOTES, params), { timeout: 30000 })
    .toEqual([{ text }]);
  expect(await extensionDb.query(PDF_PROCESSING, params)).toHaveLength(1);
  await expect(notes.note(text)).toBeVisible();
});

const STORED_NOTES = `select note.metadata->>'text' as text from content_entities page
join content_entities_relationships link on link.target_id=page.id
join content_entities note on note.id=link.source_id
where note.type='annotation' and note.user_id=$1 and page.type='pdf' and page.metadata->>'url'=$2 order by text`;

test("a second note while the first saves the PDF", async ({
  browser,
  app,
  screen,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const url = "https://arxiv.org/pdf/2302.13971";
  const params = [signedInExtension.id, url];
  expect(await extensionDb.query(SAVED_PDFS_SQL, params)).toHaveLength(0);
  await browser.goto(url);
  const prompt = new ExtensionPdfPromptPageObject(screen);
  await prompt.open.tap();
  await browser.waitForURL(
    new RegExp(`^${extension.namespace.serverOrigin}/read/`),
  );
  const viewer = new ViewerPageObject(app, screen, browser);
  await expect(viewer.drawnPage).toBeVisible({ timeout: 30000 });
  const notes = new NotesSidebarPageObject(screen);
  const texts = [
    "First " + randomUUID().slice(0, 8),
    "Second " + randomUUID().slice(0, 8),
  ];
  for (const text of texts) {
    await notes.writeNewNote(text);
    await notes.saveNote();
  }
  await expect
    .poll(() => extensionDb.query(STORED_NOTES, params), { timeout: 60000 })
    .toEqual(texts.map((text) => ({ text })));
  expect(await extensionDb.query(SAVED_PDFS_SQL, params)).toHaveLength(1);
  expect(await extensionDb.query(PDF_PROCESSING, params)).toHaveLength(1);
  for (const text of texts) await expect(notes.note(text)).toBeVisible();
});
