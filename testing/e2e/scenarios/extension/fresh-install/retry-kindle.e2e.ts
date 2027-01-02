import { expect } from "e2e";
import {
  test,
  withLibraryOffline,
  kindleClippings,
} from "../../../extension/fixtures.ts";
import { AddContentPageObject } from "../../../page-objects/add-content-page-object.ts";
import { KindleClippingsImportPageObject } from "../../../page-objects/kindle-clippings-import-page-object.ts";

test("a Kindle import shows a failed book and saves the same request on another try", async ({
  app,
  browser,
  screen,
  isolatedSignedInExtension: account,
  extensionNamespace,
  extensionDb,
}) => {
  await browser.route(/covers\.openlibrary\.org/, (route) => route.abort());
  const dashboard = new AddContentPageObject(app, screen);
  const dialog = new KindleClippingsImportPageObject(screen);
  // Book lookup also stores catalog metadata. The submitted books have the IDs it returned.
  const rows = () =>
    extensionDb.query<{ id: string; fetch_status: string; title: string }>(
      "select id,fetch_status,original_payload->'data'->>'title' as title from content_processing_requests where user_id=$1 and original_payload->'data'->>'type'='book' and original_payload->'data'->>'id' is not null order by title",
      [account.id],
    );
  await dashboard.goto();
  await dashboard.uploadFiles([kindleClippings(extensionNamespace)]);
  await expect(dialog.book("Walden")).toBeVisible();
  await withLibraryOffline(extensionNamespace, account.id, async () => {
    await dialog.importButton.click();
    await expect(dialog.importError).toBeVisible({ timeout: 30000 });
    await expect.poll(rows).toMatchObject([
      { fetch_status: "failed", title: "The Adventures of Tom Sawyer" },
      { fetch_status: "failed", title: "Walden" },
    ]);
  });
  const failed = await rows();
  await dialog.importButton.click();
  await expect(dialog.title).toBeHidden({ timeout: 30000 });
  await expect
    .poll(rows)
    .toEqual(failed.map((row) => ({ ...row, fetch_status: "completed" })));
  await expect(dashboard.card("Walden")).toBeVisible();
});
