import { expect } from "e2e";
import { savePage, signInMobileHost, test } from "../../fixtures.ts";
import { openMobileWebViews } from "../../mobile/webviews/fixtures.ts";
import { MobileWebViewsPageObject } from "../../page-objects/mobile-webviews-page-object.ts";
import { PHONE_VIEWPORT } from "../../page-objects/phone-dashboard-page-object.ts";

const article = "https://www.rfc-editor.org/rfc/rfc9309.html";

test(
  "Mobile WebViews open AI and Text library results from the search mode bottom sheet",
  { timeout: 90000 },
  async ({ app, browser, screen, accounts, evidence }) => {
    const account = await accounts.create();
    const saved = await savePage(account, article);
    const other = await savePage(
      account,
      "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/418",
    );
    if (!saved.title || !other.title) throw new Error("Missing page titles");
    await signInMobileHost(app, browser, account);
    const reader = new MobileWebViewsPageObject(app, screen, browser);
    await openMobileWebViews(app, browser, saved);

    const search = reader.phoneFooterButton("Search");
    const mode = reader.searchModeButton;
    await expect(mode).toBeVisible({ timeout: 30000 });
    await expect(search).toHaveText("Search");
    expect((await reader.searchBar.boundingBox())?.height).toBe(50);
    for (const button of [
      reader.phoneBackButton,
      reader.phoneMoreButton,
      reader.phoneFooterButton("Ask"),
      reader.phoneFooterButton("Notes"),
      reader.phoneFooterButton("Add Tags"),
    ]) {
      const box = await button.boundingBox();
      expect([box?.width, box?.height]).toEqual([50, 50]);
    }
    const tags = await reader.phoneFooterButton("Add Tags").boundingBox();
    const field = await search.boundingBox();
    const switcher = await mode.boundingBox();
    if (!tags || !field || !switcher)
      throw new Error("Missing footer controls");
    expect(tags.x + tags.width).toBeLessThanOrEqual(field.x);
    expect(field.x - (tags.x + tags.width)).toBeLessThan(tags.width);
    expect(
      Math.abs(tags.y + tags.height / 2 - (field.y + field.height / 2)),
    ).toBeLessThan(2);
    expect(field.width).toBeGreaterThan(field.height);
    await expect(mode).toHaveText("Page");
    // Reserve room for the query. A leading mode icon adds another 24px.
    expect(switcher.width).toBeLessThan(90);
    expect(switcher.x).toBeGreaterThanOrEqual(field.x + field.width);
    expect(
      Math.abs(switcher.y + switcher.height / 2 - (field.y + field.height / 2)),
    ).toBeLessThan(2);
    await app.screenshot("mobile-search-bar");
    await evidence.capture("mobile-search-bar");

    for (const choice of ["AI", "Text"] as const) {
      const current = choice === "AI" ? "This page" : "AI";
      await expect(mode).toHaveAttribute(
        "aria-description",
        choice === "AI" ? "Page" : "AI",
      );
      await mode.click();
      const option = reader.searchOption(choice);
      await expect(option).toBeVisible();
      await expect
        .poll(async () => {
          const sheet = await reader.searchModeSheet.boundingBox();
          const lastRow = await reader.searchOption("AI").boundingBox();
          return (
            sheet &&
            lastRow &&
            lastRow.y >= sheet.y &&
            lastRow.y + lastRow.height <= PHONE_VIEWPORT.height &&
            Math.round(sheet.y + sheet.height) === PHONE_VIEWPORT.height &&
            sheet.y > 0 &&
            Math.round(sheet.width) === PHONE_VIEWPORT.width
          );
        })
        .toBe(true);
      await expect(reader.searchOption(current)).toHaveAttribute(
        "aria-checked",
        "true",
      );
      if (choice === "AI") {
        await expect(reader.searchOption("This page")).toContainText(
          "Search within this page",
        );
        await expect(reader.searchOption("Ask your library")).toBeHidden();
        await app.screenshot("mobile-search-mode-sheet");
        await evidence.capture("mobile-search-mode-sheet");
        await reader.searchModeSheet.press("Escape");
        await expect(reader.searchModeSheet).toBeHidden();
        await expect(reader.phoneRouteSheet).toBeHidden();
        await expect(reader.pageSearchField).toBeHidden();
        await expect(mode).toHaveText("Page");
        await mode.click();
      }
      await option.click();
      await expect(reader.searchModeSheet).toBeHidden();
      const input = reader.phonePanelField("Search");
      await expect(input).toBeVisible({ timeout: 20000 });
      await expect(reader.sheetSearchMode).toHaveText(choice);
      expect((await reader.sheetSearchMode.boundingBox())?.width).toBeLessThan(
        choice === "AI" ? 76 : 90,
      );
      await expect(reader.searchResult(other.title)).toBeVisible();
      await expect(reader.searchResult(saved.title)).toBeVisible();
      if (choice === "Text") {
        await input.fill("teapot");
        await input.press("Enter");
        await expect(reader.searchResult(saved.title)).toBeHidden();
        await expect(reader.searchResult(other.title)).toBeVisible();
      }
      await app.screenshot(`mobile-search-${choice}`);
      if (choice === "Text") {
        await reader.sheetSearchMode.click();
        const text = reader.sheetSearchOption("Use text search");
        await expect(text).toBeVisible();
        await expect(reader.sheetSearchOption("Ask AI")).toBeHidden();
        await text.click();
        await expect(text).toBeHidden();
      }
      await reader.closePhoneRouteSheet();
      await expect(mode).toHaveText(choice);
    }

    await mode.click();
    await reader.searchOption("This page").click();
    await expect(reader.searchModeSheet).toBeHidden();
    await expect(reader.pageSearchField).toBeVisible();
    await expect(reader.phoneRouteSheet).toBeHidden();
    await reader.pageSearchButton("Clear search").click();
    await expect(mode).toHaveText("Page");
  },
);

test(
  "Mobile WebViews search this page by default, wrap in both directions and restore the footer on clear",
  { timeout: 90000 },
  async ({ app, browser, screen, accounts, evidence }) => {
    const account = await accounts.create();
    const saved = await savePage(account, article);
    await signInMobileHost(app, browser, account);
    const reader = new MobileWebViewsPageObject(app, screen, browser);
    await openMobileWebViews(app, browser, saved);

    const actions = ["Ask", "Notes", "Add Tags"] as const;
    await expect(reader.searchModeButton).toBeVisible({ timeout: 30000 });
    for (const name of actions)
      await expect(reader.phoneFooterButton(name)).toBeVisible();
    await expect(reader.searchModeButton).toHaveText("Page");
    await reader.phoneFooterButton("Search").click();
    const input = reader.pageSearchField;
    await expect(input).toBeVisible();
    await expect(reader.phoneRouteSheet).toBeHidden();
    for (const name of actions)
      await expect(reader.phoneFooterButton(name)).toBeHidden();

    // Three distant matches in RFC 9309 distinguish next from previous.
    const paragraphs = {
      1: /Please review these documents/,
      2: /These rules are not a form/,
      3: /These lines indicate whether/,
    };
    const checkMatch = async (position: keyof typeof paragraphs) => {
      await expect(reader.matchCount).toHaveText(`${position} of 3`);
      const paragraph = reader.articleParagraph(paragraphs[position]);
      await expect
        .poll(async () => {
          const box = await paragraph.boundingBox();
          return box && box.y + box.height > 0 && box.y < PHONE_VIEWPORT.height;
        })
        .toBe(true);
    };
    const previous = reader.pageSearchButton("Previous match");
    const next = reader.pageSearchButton("Next match");
    await input.fill("THESE");
    await checkMatch(1);
    await previous.click();
    await checkMatch(3);
    await app.screenshot("mobile-search-on-page");
    await evidence.capture("mobile-search-on-page");
    await next.click();
    await checkMatch(1);
    await next.click();
    await checkMatch(2);
    await expect(reader.phoneHighlightAction).toBeHidden();
    await expect(reader.phoneRouteSheet).toBeHidden();

    await input.fill("");
    await expect(input).toBeVisible();
    await expect(reader.matchCount).toHaveText("0 of 0");
    await input.fill("teapot");
    await expect(reader.matchCount).toHaveText("0 of 0");
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();
    await reader.pageSearchButton("Clear search").click();
    await expect(reader.searchModeButton).toHaveText("Page");
    await expect(input).toBeHidden();
    await expect(reader.matchCount).toBeHidden();
    for (const name of actions)
      await expect(reader.phoneFooterButton(name)).toBeVisible();
  },
);
