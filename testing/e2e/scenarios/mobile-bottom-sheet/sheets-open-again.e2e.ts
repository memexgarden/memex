import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { signIn, test } from "../../fixtures.ts";
import { BottomSheetPageObject } from "../../page-objects/bottom-sheet-page-object.ts";
import { FilterSidebarPageObject } from "../../page-objects/filter-sidebar-page-object.ts";
import { PhoneDashboardPageObject } from "../../page-objects/phone-dashboard-page-object.ts";
import { TagPickerPageObject } from "../../page-objects/tag-picker-page-object.ts";

// Real public pages; titles come from the save. Photosynthesis has the tag Biology.
const TAGGED = "https://en.wikipedia.org/wiki/Photosynthesis";
const UNTAGGED = "https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418";
const ARTICLE = "https://en.wikipedia.org/wiki/Tardigrade";

const TAG_READ = "**/rpc/search_user_tags*";

describe("phone sheets that stay mounted while closed", () => {
  test("the filters show the tags on the first tap without a wait for the server", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("libraryTagged");
    await signIn(app, browser, seeded.account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const sidebar = new FilterSidebarPageObject(app, screen);
    let tagReads = 0;
    const heldReads: Array<() => void> = [];
    await browser.route(TAG_READ, async (route) => {
      tagReads += 1;
      // Only the read of the dashboard gets its answer.
      if (tagReads > 1) {
        await new Promise<void>((resolve) => heldReads.push(resolve));
      }
      await route.continue();
    });
    try {
      const preloaded = browser.waitForResponse(TAG_READ);
      await dashboard.goto();
      await preloaded;

      await dashboard.filtersButton.click();
      await sidebar.expandFilter("Tags");

      await expect(sidebar.tagRow("Biology")).toBeVisible();
    } finally {
      for (const release of heldReads) release();
    }
  });

  test("the search mode sheet shows the chosen mode when it opens again", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("libraryTagged");
    await signIn(app, browser, seeded.account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const sheets = new BottomSheetPageObject(screen);
    const mode = "Search mode";
    await dashboard.goto();
    await expect(dashboard.card(seeded.page(TAGGED).title!)).toBeVisible();
    await expect(sheets.sheet(mode)).toBeHidden();

    for (const choice of ["AI Search", "Text Search"]) {
      await dashboard.searchModeButton.click();
      await expect(sheets.menuChoice(mode, choice)).not.toBeChecked();
      await sheets.menuChoice(mode, choice).click();
      await expect(sheets.sheet(mode)).toBeHidden();

      await dashboard.searchModeButton.click();
      await expect(sheets.menuChoice(mode, choice)).toBeChecked();
      await sheets.dismissWithEscape(mode);
      await expect(sheets.sheet(mode)).toBeHidden();
    }
  });

  test("the filters show a tag that was created while they were closed", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const {
      account,
      pages: [page],
    } = await accounts.copy("otherReader", { urls: [ARTICLE] });
    await signIn(app, browser, account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const sheets = new BottomSheetPageObject(screen);
    const sidebar = new FilterSidebarPageObject(app, screen);
    const picker = new TagPickerPageObject(screen);
    const filters = "Search filters";
    const newTag = "Water bears";
    await dashboard.goto();
    await expect(dashboard.card(page!.title!)).toBeVisible();
    await dashboard.filtersButton.click();
    await sidebar.expandFilter("Tags");
    await expect(sidebar.tagRow(newTag)).toBeHidden();
    await sheets.dragBarAway(filters);
    await expect(sheets.sheet(filters)).toBeHidden();

    await dashboard.tapCard(page!.title!);
    await sheets.chooseCardAction("Tag");
    await picker.search(newTag);
    await picker.createRow(newTag).click();
    await picker.close();
    await expect(dashboard.cardTag(page!.title!, newTag)).toBeVisible();

    await dashboard.filtersButton.click();
    await expect(sidebar.tagRow(newTag)).toBeVisible();
    const [created] = await backend.rows<{ id: string }>(account, "user_tags", {
      select: "id",
      type: "eq.tag",
      name: `eq.${newTag}`,
    });
    await expect
      .poll(async () => {
        const rows = await backend.rows<{ tag_id: string }>(
          account,
          "user_content_entity_tags",
          { select: "tag_id", content_entity_id: `eq.${page!.id}` },
        );
        return rows.map((row) => row.tag_id);
      })
      .toContain(created!.id);
  });

  test("the filters keep their open section and still filter when they open again", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("libraryTagged");
    await signIn(app, browser, seeded.account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const sheets = new BottomSheetPageObject(screen);
    const sidebar = new FilterSidebarPageObject(app, screen);
    const filters = "Search filters";
    await dashboard.goto();
    await expect(dashboard.card(seeded.page(UNTAGGED).title!)).toBeVisible();

    await dashboard.filtersButton.click();
    await sidebar.expandFilter("Tags");
    await expect(sidebar.tagRow("Biology")).toBeVisible();
    await sheets.dragBarAway(filters);
    await expect(sheets.sheet(filters)).toBeHidden();

    await dashboard.filtersButton.click();
    await sidebar.tagRow("Biology").click();
    await sheets.dismissWithEscape(filters);

    await expect(sheets.sheet(filters)).toBeHidden();
    await expect(dashboard.card(seeded.page(TAGGED).title!)).toBeVisible();
    await expect(dashboard.card(seeded.page(UNTAGGED).title!)).toBeHidden();
  });
});
