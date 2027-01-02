import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { libraryEntryId, signIn, test } from "../../fixtures.ts";
import { saveCapturedPagesFromTwoDomains } from "../../fixtures-captured-pages.ts";
import { BottomSheetPageObject } from "../../page-objects/bottom-sheet-page-object.ts";
import {
  PHONE_VIEWPORT,
  PhoneDashboardPageObject,
} from "../../page-objects/phone-dashboard-page-object.ts";

// Real public pages; titles and URLs come from the save. "tardigrade"
// occurs only in the Tardigrade article's title (see search/keyword-search).
const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";
const TARDIGRADE = "https://en.wikipedia.org/wiki/Tardigrade";

describe("the dashboard on a phone", () => {
  test("switches between AI and Text in the phone search bar and searches the library", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const [echidna, meter] = await saveCapturedPagesFromTwoDomains(account);
    await signIn(app, browser, account);
    const phone = new PhoneDashboardPageObject(app, browser, screen);
    const sheets = new BottomSheetPageObject(screen);
    await phone.goto();
    await expect(phone.card(meter.title)).toBeVisible();
    await expect(phone.card(echidna.title)).toBeVisible();
    for (const button of [
      phone.settingsButton,
      phone.sortButton,
      phone.filtersButton,
    ]) {
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect([box?.width, box?.height]).toEqual([50, 50]);
      expect(await phone.buttonIconSize(button)).toEqual([20, 20]);
    }
    const mode = phone.searchModeButton;
    await expect(mode).toHaveAttribute("aria-description", "Text");
    expect((await phone.searchBar.boundingBox())?.height).toBe(50);
    const field = await phone.searchField.boundingBox();
    const switcher = await mode.boundingBox();
    if (!field || !switcher) throw new Error("Missing phone search controls");
    expect(switcher.x).toBeGreaterThanOrEqual(field.x + field.width);
    await app.screenshot("phone-dashboard-search");
    await evidence.capture("phone-dashboard-search");

    const sheet = "Search mode";
    const text = sheets.menuChoice(sheet, "Text Search");
    const ai = sheets.menuChoice(sheet, "AI Search");
    await mode.click();
    await expect
      .poll(() => sheets.settledEdge(sheet, PHONE_VIEWPORT.height))
      .toBe("bottom");
    await expect(text).toHaveAttribute("aria-checked", "true");
    await expect(text).toContainText("Exact words or phrases");
    await expect(ai).toContainText("For meaning and vague memories");
    await expect(phone.askYourLibrary).toContainText(
      "Get answers from everything you saved",
    );
    await expect(sheets.menuChoice(sheet, "This page")).toBeHidden();
    await app.screenshot("phone-dashboard-search-modes");
    await evidence.capture("phone-dashboard-search-modes");
    await ai.click();
    await expect(mode).toHaveAttribute("aria-description", "AI");
    await expect(sheets.sheet(sheet)).toBeHidden();
    await mode.click();
    await expect(ai).toHaveAttribute("aria-checked", "true");
    await text.click();
    await expect(mode).toHaveAttribute("aria-description", "Text");
    await expect(sheets.sheet(sheet)).toBeHidden();

    await phone.searchField.fill("echidna");
    await browser.setViewport({ width: 1280, height: 720 });
    // The wide viewport opens the filters, which cover the search field.
    const filters = sheets.sheet("Search filters");
    await expect(filters).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(filters).toBeHidden();
    await expect(phone.searchField).toHaveValue("echidna");
    await evidence.capture("desktop-dashboard-draft");
    await browser.setViewport(PHONE_VIEWPORT);
    await expect(phone.searchField).toHaveValue("echidna");
    await phone.search("echidna");
    await expect(phone.searchField).toHaveValue("echidna");
    await expect(phone.card(meter.title)).toBeHidden();
    await expect(phone.card(echidna.title)).toBeVisible();
  });

  test("shows the library with the bottom bar, and a search narrows it to the matching item", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("library");
    const photosynthesis = seeded.page(PHOTOSYNTHESIS);
    const tardigrade = seeded.page(TARDIGRADE);
    await signIn(app, browser, seeded.account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    await dashboard.goto();
    await expect(dashboard.card(photosynthesis!.title!)).toBeVisible();
    await expect(dashboard.card(tardigrade!.title!)).toBeVisible();
    await expect(dashboard.settingsButton).toBeVisible();
    await expect(dashboard.sortButton).toBeVisible();
    await expect(dashboard.filtersButton).toBeVisible();

    await dashboard.searchUntilShown("tardigrade", tardigrade!.title!);

    await expect(dashboard.card(tardigrade!.title!)).toBeVisible();
    await expect(dashboard.card(photosynthesis!.title!)).toBeHidden();

    await dashboard.clearSearch();

    await expect(dashboard.card(photosynthesis!.title!)).toBeVisible();
    await expect(dashboard.card(tardigrade!.title!)).toBeVisible();
    // The phone layout survives a reload.
    await browser.reload();
    await expect(dashboard.card(tardigrade!.title!)).toBeVisible();
    await dashboard.tapCard(tardigrade!.title!);
    await expect(
      new BottomSheetPageObject(screen).cardActionsSheet,
    ).toBeVisible();
  });

  test("Annotate opens the saved page in the reader in a new tab and leaves the dashboard as it was", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const seeded = await accounts.seeded("library");
    const page = seeded.page(TARDIGRADE);
    await signIn(app, browser, seeded.account);
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const sheets = new BottomSheetPageObject(screen);
    await dashboard.goto();
    await dashboard.tapCard(page.title!);

    const pageTab = await browser.waitForPopup(() =>
      sheets.chooseCardAction("Annotate"),
    );

    // A phone's browser has no Memex tools on the page itself.
    const entryId = await libraryEntryId(backend, seeded.account, page.id);
    await expect
      .poll(async () => new URL(await pageTab.url()).pathname)
      .toBe(`/read/${entryId}`);
    await pageTab.close();
    await expect(dashboard.card(page.title!)).toBeVisible();
    await expect(sheets.cardActionsSheet).toBeHidden();
    await expect(browser).toHaveURL(/\/dashboard\?mobilePreview=1$/);
  });
});
