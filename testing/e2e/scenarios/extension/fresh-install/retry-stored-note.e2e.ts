import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { expect } from "e2e";
import { test, withLibraryOffline } from "../../../extension/fixtures.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

test("a note that fails after reaching the server keeps its text and can be retried", async ({
  browser,
  extension,
  isolatedSignedInExtension: account,
  extensionNamespace,
  extensionDb,
}) => {
  const note = "What does this response mean? " + crypto.randomUUID();
  await extension.openWebsite(
    browser,
    "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204",
  );
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await sidebar.savePage.tap();
  await expect(sidebar.deleteSavedPage).toBeVisible();
  const rows = () =>
    extensionDb.query<{
      id: string;
      fetch_status: string;
      text: string;
    }>(
      "select id,fetch_status,original_payload #>> '{data,content,content,1,content,0,text}' as text from content_processing_requests where user_id=$1 and original_payload->'data'->>'type'='annotation' and original_payload #>> '{data,content,content,1,content,0,text}'=$2",
      [account.id, note],
    );
  await withLibraryOffline(extensionNamespace, account.id, async () => {
    await sidebar.addNote(note);
    await expect(sidebar.retrySavingNote).toBeVisible({ timeout: 30000 });
    await expect.poll(rows).toMatchObject([
      {
        fetch_status: "failed",
        text: note,
      },
    ]);
  });
  const [failed] = await rows();
  await sidebar.retrySavingNote.tap();
  await expect
    .poll(rows, { timeout: 30000 })
    .toMatchObject([{ id: failed!.id, fetch_status: "completed" }]);
  await expect(sidebar.retrySavingNote).toBeHidden();
  await expect(sidebar.note(note)).toBeVisible();
});

test("a failed highlight keeps its selection for Retry", async ({
  browser,
  extension,
  isolatedSignedInExtension: account,
  extensionNamespace,
  extensionDb,
}) => {
  const url =
    "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/100";
  await extension.openWebsite(browser, url);
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await sidebar.savePage.tap();
  await expect(sidebar.deleteSavedPage).toBeVisible();
  const host = new ExtensionHostPageObject(browser);
  const quote = await host.dragSelectFirstLine(host.firstParagraph);
  expect(quote.length).toBeGreaterThan(10);
  const rows = () =>
    extensionDb.query<{ id: string; fetch_status: string; quote: string }>(
      `select r.id, r.fetch_status, ref->'entity'->>'quote' as quote
       from content_processing_requests r,
         jsonb_array_elements(r.original_payload->'unsavedReferences') ref
       where r.user_id=$1 and r.original_payload->'data'->>'type'='annotation'
         and ref->'entity'->>'type'='selector'`,
      [account.id],
    );
  const selectors = () =>
    extensionDb.query<{ id: string; fetch_status: string; quote: string }>(
      `select id,fetch_status,original_payload->'data'->>'quote' as quote
       from content_processing_requests where user_id=$1
       and original_payload->'data'->>'type'='selector'`,
      [account.id],
    );
  // The button shows "Delete" before the server has the page. A page that fails
  // in the outage ends the save before its highlight.
  await expect
    .poll(() =>
      extensionDb.query(
        "select library.content_id from user_content_entities library join content_entities page on page.id=library.content_id where library.user_id=$1 and page.type='web'",
        [account.id],
      ),
    )
    .toHaveLength(1);
  await withLibraryOffline(extensionNamespace, account.id, async () => {
    await browser.keyboard.press("Alt+h");
    await expect.poll(rows).toMatchObject([{ fetch_status: "failed", quote }]);
    await expect
      .poll(selectors)
      .toMatchObject([{ fetch_status: "failed", quote }]);
    await expect(sidebar.retrySavingNote).toBeVisible();
  });
  const [failed] = await rows();
  const [selector] = await selectors();
  await sidebar.retrySavingNote.tap();
  await expect
    .poll(selectors)
    .toEqual([{ id: selector!.id, fetch_status: "completed", quote }]);
  await expect
    .poll(rows)
    .toEqual([{ id: failed!.id, fetch_status: "completed", quote }]);
  await expect(sidebar.retrySavingNote).toBeHidden();
  await extension.openWebsite(browser, url);
  await expect(host.highlights.first()).toBeVisible();
});
