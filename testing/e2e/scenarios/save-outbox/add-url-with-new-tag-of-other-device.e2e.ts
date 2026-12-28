import { expect } from "e2e";
import { signIn, tagContent, test } from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";
import { BottomSheetPageObject } from "../../page-objects/bottom-sheet-page-object.ts";

const TAG_SEARCH = "**/rpc/search_user_tags*";

test("adding a URL offers a tag that the person made on another device after the dashboard opened", async ({
  app,
  browser,
  screen,
  accounts,
  evidence,
}) => {
  const account = await accounts.create();
  await signIn(app, browser, account);
  const addContent = new AddContentPageObject(app, screen);
  await addContent.goto();
  await expect(addContent.addMenuButton).toBeVisible();
  const tag = await tagContent(account, "Biology", []);

  await addContent.openAddUrls();
  await addContent.selectTagsButton.click();
  await addContent.searchTag(tag.name);
  await expect(addContent.tagPickerRows).toHaveText([tag.name]);
  await evidence.capture("search-existing-tag", addContent.tagPicker);
  await addContent.chooseExistingTag(tag.name);
  await new BottomSheetPageObject(screen).dismissWithEscape(
    "Assign tags to imported content",
  );

  await expect(addContent.tagPicker).toBeHidden();
  await expect(addContent.chosenTag(tag.name)).toBeVisible();
});

test("the tag search of Add content shows that it runs, and offers a retry when it fails", async ({
  app,
  browser,
  screen,
  accounts,
  evidence,
}) => {
  const account = await accounts.create();
  await signIn(app, browser, account);
  const addContent = new AddContentPageObject(app, screen);
  await addContent.goto();
  await expect(addContent.addMenuButton).toBeVisible();
  const tag = await tagContent(account, "Biology", []);
  let failSearch = () => {};
  const searchFails = new Promise<void>((resolve) => {
    failSearch = resolve;
  });
  await browser.route(TAG_SEARCH, async (route) => {
    await searchFails;
    await route.fulfill({
      status: 500,
      json: { message: "Internal Server Error" },
    });
  });

  // The picker also searches when it opens, so it cannot know the tag yet.
  await addContent.openAddUrls();
  await addContent.selectTagsButton.click();
  await addContent.searchTag(tag.name);
  await expect(addContent.tagSearchProgress).toBeVisible();
  await evidence.capture("tag-search-runs", addContent.tagPicker);

  failSearch();
  await expect(addContent.tagLoadError).toBeVisible();
  await expect(addContent.tagSearchProgress).toBeHidden();
  await evidence.capture("tag-search-failed", addContent.tagPicker);

  await browser.unroute(TAG_SEARCH);
  await addContent.retryTagLoadButton.click();
  await expect(addContent.tagPickerRows).toHaveText([tag.name]);
  await expect(addContent.tagLoadError).toBeHidden();
});
