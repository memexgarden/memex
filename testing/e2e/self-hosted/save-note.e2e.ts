import { expect } from "e2e";
import { openPageNotes, registerServer, test } from "./fixtures.ts";

test.beforeAll(async () => {
  await registerServer();
});

test("the extension pairs with the server and saves a note there", async ({
  browser,
  extension,
  journey,
  serverNotes,
}) => {
  const { serverOrigin } = extension.namespace;
  const stored = await extension.storedServers();
  expect(stored.active).toBe(serverOrigin);
  expect(stored.accounts[serverOrigin]).toBe(journey.email);

  const sidebar = await openPageNotes(browser, extension);
  await expect(sidebar.noteEditor).toBeVisible({ timeout: 15_000 });
  await sidebar.addNote(journey.note);
  await expect(sidebar.note(journey.note)).toBeVisible();
  await expect.poll(serverNotes, { timeout: 30_000 }).toEqual([journey.note]);
});
