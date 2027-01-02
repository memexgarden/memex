import { expect } from "e2e";
import { openSavedPageNotes, test } from "./fixtures.ts";

test("the note is on the server and the extension still shows it", async ({
  browser,
  extension,
  journey,
  serverNotes,
  discovery,
}) => {
  // Set by the job after an update: the version that must answer now.
  const version = process.env.E2E_SELF_HOSTED_VERSION?.trim();
  if (version) {
    expect(await discovery()).toMatchObject({ serverVersion: version });
  }
  expect(await serverNotes()).toEqual([journey.note]);

  const sidebar = await openSavedPageNotes(browser, extension);
  await expect(sidebar.note(journey.note)).toBeVisible({ timeout: 30_000 });
});
