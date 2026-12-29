import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { openAsHostedMemex, storedConsent } from "../../fixtures-hosted.ts";
import { savePage, signIn, test } from "../../fixtures.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { PHONE_VIEWPORT } from "../../page-objects/phone-dashboard-page-object.ts";
import { SettingsPageObject } from "../../page-objects/settings-page-object.ts";
import { UsageDataPageObject } from "../../page-objects/usage-data-page-object.ts";

// A real public page.
const PAGE_URL = "https://en.wikipedia.org/wiki/Tardigrade";

describe("usage data of a visitor who creates an account", () => {
  test("outside Europe a visit belongs to the account from the start, without a recording", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const { app, sent } = await openAsHostedMemex(local, browser, {
      country: "US",
    });
    const usageData = new UsageDataPageObject(screen);
    const dashboard = new LibraryPageObject(app, screen);
    const settings = new SettingsPageObject(app, screen);
    const idsOf = (name: string) =>
      sent
        .events()
        .filter(({ event }) => event === name)
        .map(({ properties }) => properties.distinct_id);

    await app.open("/dashboard");
    await expect
      .poll(() => idsOf("$pageview"), { timeout: 30_000 })
      .not.toHaveLength(0);
    const [visitor] = idsOf("$pageview");
    expect(sent.events()[0].properties.$cookieless_mode).not.toBe(true);
    await signIn(local, browser, account);
    const page = await savePage(account, PAGE_URL);
    await dashboard.goto();
    await expect(usageData.question).toContainText("under a code", {
      timeout: 30_000,
    });
    await expect
      .poll(
        () =>
          sent.events().find(({ event }) => event === "$identify")?.properties,
        { timeout: 30_000 },
      )
      .toMatchObject({ $anon_distinct_id: visitor });
    const [code] = idsOf("$identify");
    await dashboard.goto();
    await expect
      .poll(() => idsOf("$pageview").at(-1), { timeout: 30_000 })
      .toBe(code);
    await evidence.capture("connected-question", usageData.question, {
      layout: true,
    });
    await browser.setViewport(PHONE_VIEWPORT);
    await dashboard.goto();
    await expect(usageData.question).toBeVisible({ timeout: 30_000 });
    await evidence.capture("connected-question-on-phone", usageData.question, {
      layout: true,
    });
    await settings.openFromPhoneAccountSheet();
    await settings.openPage("Account");
    await expect(usageData.allowInSettings).toBeVisible();
    await evidence.capture("connected-setting-on-phone", settings.dialog, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await settings.openFromDashboard();
    await settings.openPage("Account");
    await expect(usageData.allowInSettings).toBeVisible();
    await evidence.capture("connected-setting", settings.dialog, {
      layout: true,
    });
    await settings.close();
    expect(sent.names()).not.toContain("$snapshot");
    expect(await storedConsent(account)).toBeNull();
    const text = sent.text();
    for (const secret of [account.id, account.email, "tardigrade"])
      expect(text).not.toContain(secret.toLowerCase());

    await usageData.refuse();
    await expect.poll(() => storedConsent(account)).toBe("denied");
    const stoppedAt = Date.now();
    await dashboard.goto();
    await expect(dashboard.card(page.title!)).toBeVisible();
    expect(sent.after(stoppedAt)).toEqual([]);
  });

  test("an answer that a visitor changes in the privacy policy belongs to the new account", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const { app, sent } = await openAsHostedMemex(local, browser, {
      country: "US",
    });
    const usageData = new UsageDataPageObject(screen);
    const dashboard = new LibraryPageObject(app, screen);
    const settings = new SettingsPageObject(app, screen);

    await app.open("/privacy");
    await expect(usageData.question).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => sent.names(), { timeout: 30_000 })
      .toContain("$pageview");
    await usageData.refuse();
    await expect(usageData.chosen("No thanks")).toBeVisible();
    await evidence.capture("policy-refused", usageData.question, {
      layout: true,
    });
    const stoppedAt = Date.now();
    await app.open("/privacy");
    await expect(usageData.chosen("No thanks")).toBeVisible({
      timeout: 30_000,
    });
    expect(sent.after(stoppedAt)).toEqual([]);

    await usageData.allow();
    await expect(usageData.chosen("Allow")).toBeVisible();
    await evidence.capture("policy-allowed", usageData.question, {
      layout: true,
    });
    await app.open("/privacy");
    await expect(usageData.chosen("Allow")).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => sent.after(stoppedAt), { timeout: 30_000 })
      .toContain("$pageview");
    expect(await storedConsent(account)).toBeNull();

    await signIn(local, browser, account);
    const page = await savePage(account, PAGE_URL);
    await dashboard.goto();
    await expect
      .poll(() => storedConsent(account), { timeout: 30_000 })
      .toBe("granted");
    await dashboard.goto();
    await expect(dashboard.card(page.title!)).toBeVisible({ timeout: 30_000 });
    await settings.openFromDashboard();
    await settings.openPage("Account");
    // The app has read the answer then.
    await expect(settings.switchNamed("Help improve Memex")).toBeChecked();
    await settings.close();
    await expect(dashboard.card(page.title!)).toBeVisible();
    await expect(usageData.question).toBeHidden();
  });
});
