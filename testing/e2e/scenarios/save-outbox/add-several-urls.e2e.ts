import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  signIn,
  test,
  processingRequests,
  waitForLibrary,
} from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";

// Expected titles come from the articles that Memex saved from recordings.
const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";
const MITOCHONDRION = "https://en.wikipedia.org/wiki/Mitochondrion";
const PLATE_TECTONICS = "https://en.wikipedia.org/wiki/Plate_tectonics";
// Memex refuses Facebook Stories without a request to the site.
const UNSUPPORTED =
  "https://www.facebook.com/permalink.php?story_fbid=104023321028867";

describe("add several URLs at once", () => {
  test("asks for one link per line, then saves every link of the list once", async ({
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

    // A comma can be part of a link, so it does not separate two links.
    await addContent.importUrls(
      `${PHOTOSYNTHESIS}\n${MITOCHONDRION}, ${PHOTOSYNTHESIS}`,
    );
    await expect(addContent.oneLinkPerLineMessage).toBeVisible();
    expect(await processingRequests(backend, account)).toHaveLength(0);

    // The third link repeats the first one.
    await addContent.urlsField.fill(
      `${PHOTOSYNTHESIS}\n${MITOCHONDRION},\n${PHOTOSYNTHESIS}\n${PLATE_TECTONICS}`,
    );
    await expect(addContent.oneLinkPerLineMessage).toBeHidden();
    await addContent.importButton.click();

    const entities = await waitForLibrary(backend, account, 3);
    expect(
      entities.map((entity) => entity.metadata.normalized_url).sort(),
    ).toEqual([
      "en.wikipedia.org/wiki/Mitochondrion",
      "en.wikipedia.org/wiki/Photosynthesis",
      "en.wikipedia.org/wiki/Plate_tectonics",
    ]);
    for (const entity of entities) {
      await expect(addContent.cardTitles(entity.metadata.title!)).toHaveCount(
        1,
      );
    }
    // The import summary counts the repeated link twice ("4 saved");
    // reported to Oliver, so it is not asserted here.
    await browser.reload();
    for (const entity of entities) {
      await expect(addContent.cardTitles(entity.metadata.title!)).toHaveCount(
        1,
      );
    }
  });

  test("saves the good links and lists the one that fails", async ({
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

    await addContent.importUrls(`${MITOCHONDRION}\n${UNSUPPORTED}`);

    const [entity] = await waitForLibrary(backend, account, 1);
    expect(entity!.metadata.normalized_url).toBe(
      "en.wikipedia.org/wiki/Mitochondrion",
    );
    await expect(addContent.cardTitles(entity!.metadata.title!)).toHaveCount(1);
    await addContent.showImportSummary();
    await expect(addContent.importSummary(1, 1)).toBeVisible();
    await browser.reload();
    await expect(addContent.failedSavesCount(1)).toBeVisible();
    await addContent.openFailedSaves();
    await expect(addContent.failedSave(UNSUPPORTED)).toBeVisible();
  });
});
