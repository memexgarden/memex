import { expect } from "e2e";
import { openSavedPageNotes, test } from "./fixtures.ts";

test("a deleted note is gone from the server", async ({
  browser,
  extension,
  journey,
  serverNotes,
}) => {
  const sidebar = await openSavedPageNotes(browser, extension);
  await expect(sidebar.note(journey.note)).toBeVisible({ timeout: 30_000 });

  await sidebar.deleteNote(journey.note);

  await expect(sidebar.note(journey.note)).toHaveCount(0);
  await expect.poll(serverNotes, { timeout: 30_000 }).toEqual([]);
});
