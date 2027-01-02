import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { openInApp, signIn, test } from "../../fixtures.ts";
import { FilterSidebarPageObject } from "../../page-objects/filter-sidebar-page-object.ts";
import { PhoneDashboardPageObject } from "../../page-objects/phone-dashboard-page-object.ts";

const TARDIGRADE = "https://en.wikipedia.org/wiki/Tardigrade";

describe("the dashboard in the app", () => {
  test("a tablet becomes a desktop while a trackpad is connected, without a reload", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const seeded = await accounts.seeded("library");
    await signIn(app, browser, seeded.account);
    const { setMouse } = await openInApp(browser, "tablet");
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const card = dashboard.card(seeded.page(TARDIGRADE).title!);
    // A tablet shows the actions of a row. A desktop shows them on hover.
    const addView = new FilterSidebarPageObject(app, screen).addViewButton;
    // An iPad mini.
    await browser.setViewport({ width: 744, height: 1133 });
    await app.open("/dashboard");
    await expect(card).toBeVisible();
    await expect(addView).toBeVisible();
    await evidence.capture("tablet", card, { layout: true });

    await setMouse(true);
    await expect(addView).toBeHidden();
    await expect(card).toBeVisible();
    await evidence.capture("tablet-trackpad", card, { layout: true });

    await setMouse(false);
    await expect(addView).toBeVisible();

    // A narrow split screen has room for the phone layout only.
    await browser.setViewport({ width: 420, height: 1133 });
    await expect(dashboard.settingsButton).toBeVisible();
    await expect(addView).toBeHidden();
    await evidence.capture("tablet-split-screen", card, { layout: true });
  });

  test("a phone keeps its layout when a mouse is connected", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const seeded = await accounts.seeded("library");
    await signIn(app, browser, seeded.account);
    const { setMouse } = await openInApp(browser, "phone");
    const dashboard = new PhoneDashboardPageObject(app, browser, screen);
    const card = dashboard.card(seeded.page(TARDIGRADE).title!);
    await browser.setViewport({ width: 390, height: 844 });
    await app.open("/dashboard");
    await expect(card).toBeVisible();
    await setMouse(true);
    await expect(dashboard.settingsButton).toBeVisible();
    await expect(card).toBeVisible();
    await evidence.capture("phone-mouse", card, { layout: true });
  });
});
