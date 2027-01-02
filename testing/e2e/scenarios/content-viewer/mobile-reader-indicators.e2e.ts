import { expect } from "e2e";
import {
  addNote,
  savePage,
  signIn,
  signInMobileHost,
  test,
} from "../../fixtures.ts";
import { saveCapturedPagesFromTwoDomains } from "../../fixtures-captured-pages.ts";
import { openMobileWebViews } from "../../mobile/webviews/fixtures.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { MobileWebViewsPageObject } from "../../page-objects/mobile-webviews-page-object.ts";
import { PHONE_VIEWPORT } from "../../page-objects/phone-dashboard-page-object.ts";

test("library distinguishes cards with notes on phone and desktop", async ({
  accounts,
  app,
  browser,
  screen,
  evidence,
}) => {
  const account = await accounts.create();
  const [page, other] = await saveCapturedPagesFromTwoDomains(account);
  await addNote(account, page.id, "Review the article");
  await signIn(app, browser, account);
  const library = new LibraryPageObject(app, screen);
  for (const viewport of [{ width: 1280, height: 720 }, PHONE_VIEWPORT]) {
    await browser.setViewport(viewport);
    await library.goto();
    const button = library.cardNotesButton(page.title);
    await expect(button).toHaveAttribute("aria-label", "View Notes");
    await expect(library.card(other.title)).toBeVisible();
    await expect(library.cardNotesButton(other.title)).toBeHidden();
    await expect(button).toBeVisible();
    await evidence.capture(`library-notes-${viewport.width}`, undefined, {
      scale: 1,
      layout: true,
    });
  }
});

test("saved article omits the heart and its linked article offers Save", async ({
  accounts,
  app,
  browser,
  screen,
  evidence,
}) => {
  const account = await accounts.create();
  const saved = await savePage(
    account,
    "https://getbootstrap.com/docs/5.3/getting-started/introduction/",
  );
  const linked = "https://getbootstrap.com/docs/5.3/getting-started/contents/";
  await addNote(account, saved.id, "Review the Bootstrap installation steps");
  await signInMobileHost(app, browser, account);
  const reader = new MobileWebViewsPageObject(app, screen, browser);
  await openMobileWebViews(app, browser, saved, linked);
  await expect(reader.contentsLink).toBeVisible({ timeout: 30000 });
  await expect(reader.phoneFooterButton("Notes")).toBeVisible({
    timeout: 30000,
  });
  await expect(reader.phoneFooterButton("Notes")).toHaveAttribute(
    "aria-description",
    "Has notes",
    { timeout: 30000 },
  );
  await evidence.capture("saved", undefined, { scale: 1, layout: true });
  const hadHeart =
    (await reader.phoneFooterButton("Saved").isVisible()) ||
    (await reader.phoneFooterButton("Save Page").isVisible());
  await reader.contentsLink.click();
  await expect(reader.contentsTitle).toBeVisible({ timeout: 20000 });
  await expect(reader.phoneFooterButton("Save Page")).toBeVisible({
    timeout: 30000,
  });
  await evidence.capture("linked", undefined, { scale: 1, layout: true });
  expect(hadHeart).toBe(false);
});
