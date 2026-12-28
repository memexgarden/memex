import { expect } from "e2e";
import { ExtensionPairingPageObject } from "../page-objects/extension-pairing-page-object.ts";
import { ExtensionServersPageObject } from "../page-objects/extension-servers-page-object.ts";
import { openPageNotes, registerServer, test } from "./fixtures.ts";

test.beforeAll(async () => {
  await registerServer();
});

test("the extension pairs with the server and saves a note there", async ({
  app,
  browser,
  screen,
  extension,
  journey,
  serverNotes,
}) => {
  const { serverOrigin } = extension.namespace;
  await extension.openOptions(browser, "instances");
  const servers = new ExtensionServersPageObject(screen);
  await expect(servers.server(serverOrigin)).toBeVisible();
  expect((await extension.storedServers()).active).toBe(serverOrigin);
  await servers.last.signIn.tap();
  const pairingPage = async () =>
    (await extension.openTabUrls()).find((url) =>
      url.startsWith(`${serverOrigin}/auth/extension-pairing?nonce=`),
    );
  await expect.poll(pairingPage, { timeout: 15_000 }).toBeTruthy();
  // The runner does not follow the tab that the extension opens.
  await browser.goto((await pairingPage())!);
  const pairing = new ExtensionPairingPageObject(app, screen);
  await pairing.connect.tap();
  await expect(pairing.connected).toBeVisible({ timeout: 15_000 });
  expect((await extension.storedServers()).accounts[serverOrigin]).toBe(
    journey.email,
  );

  const sidebar = await openPageNotes(browser, extension);
  await expect(sidebar.noteEditor).toBeVisible({ timeout: 15_000 });
  await sidebar.addNote(journey.note);
  await expect(sidebar.note(journey.note)).toBeVisible();
  await expect.poll(serverNotes, { timeout: 30_000 }).toEqual([journey.note]);
});
