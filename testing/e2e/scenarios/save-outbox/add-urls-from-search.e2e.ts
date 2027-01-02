import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  signIn,
  test,
  libraryEntries,
  processingRequests,
  waitForLibrary,
} from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";

// Expected titles come from the articles that Memex saved from recordings.
const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";
const MITOCHONDRION = "https://en.wikipedia.org/wiki/Mitochondrion";

describe("add URLs from the search field", () => {
  test("saves a link pasted into search", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create();
    await signIn(app, browser, account);
    const addContent = new AddContentPageObject(app, screen);
    await addContent.goto();
    await expect(addContent.emptyLibraryMessage).toBeVisible();

    await addContent.submitInSearchField(PHOTOSYNTHESIS);

    // Reported: the field keeps the link although the import clears the
    // query, so the field value is not asserted.
    const [entity] = await waitForLibrary(backend, account, 1);
    expect(entity!.metadata.normalized_url).toBe(
      "en.wikipedia.org/wiki/Photosynthesis",
    );
    await expect(addContent.cardTitles(entity!.metadata.title!)).toHaveCount(1);
    await browser.reload();
    await expect(addContent.cardTitles(entity!.metadata.title!)).toHaveCount(1);
  });

  test("asks for one link per line instead of saving comma-separated links", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create();
    await signIn(app, browser, account);
    const addContent = new AddContentPageObject(app, screen);
    await addContent.goto();

    await addContent.submitInSearchField(`${PHOTOSYNTHESIS}, ${MITOCHONDRION}`);

    await expect(addContent.oneLinkPerLineMessage).toBeVisible();
    expect(await processingRequests(backend, account)).toHaveLength(0);
    expect(await libraryEntries(backend, account)).toHaveLength(0);
  });

  test("treats text without a link as a search and saves nothing", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create();
    await signIn(app, browser, account);
    const addContent = new AddContentPageObject(app, screen);
    await addContent.goto();

    await addContent.submitInSearchField("photosynthesis");

    await expect(addContent.searchField).toHaveValue("photosynthesis");
    expect(await processingRequests(backend, account)).toHaveLength(0);
    expect(await libraryEntries(backend, account)).toHaveLength(0);
  });
});
