import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  openAsHostedMemex,
  openAsSelfHostedMemex,
  storedConsent,
} from "../../fixtures-hosted.ts";
import { loseSettingsSaves } from "../../fixtures-routes.ts";
import {
  addNote,
  savePage,
  signIn,
  test,
  type SavedPage,
} from "../../fixtures.ts";
import { AppShellPageObject } from "../../page-objects/app-shell-page-object.ts";
import { FilterSidebarPageObject } from "../../page-objects/filter-sidebar-page-object.ts";
import { GetStartedPageObject } from "../../page-objects/get-started-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { NotesSidebarPageObject } from "../../page-objects/notes-sidebar-page-object.ts";
import {
  PHONE_VIEWPORT,
  PhoneDashboardPageObject,
} from "../../page-objects/phone-dashboard-page-object.ts";
import { SaveAnywherePromptPageObject } from "../../page-objects/save-anywhere-prompt-page-object.ts";
import { SettingsPageObject } from "../../page-objects/settings-page-object.ts";
import { UsageDataPageObject } from "../../page-objects/usage-data-page-object.ts";
import { ViewerPageObject } from "../../page-objects/viewer-page-object.ts";

// Real public pages.
const PAGE_URLS = [
  "https://en.wikipedia.org/wiki/Tardigrade",
  "https://en.wikipedia.org/wiki/Sourdough",
];
const NOTE = "Feed the starter twice a day";
const SEARCH = "microscopic";

/** Words of what the account saved, wrote and searched for. */
const SAVED_WORDS = [
  "tardigrade",
  "sourdough",
  "wikipedia",
  "feed the starter",
  "microscopic",
];

describe("usage data of hosted Memex", () => {
  test("a yes sends clicks and a recording, but nothing that was saved", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const pages: SavedPage[] = [];
    for (const url of PAGE_URLS) pages.push(await savePage(account, url));
    const page = pages.at(-1)!;
    await addNote(account, page.id, NOTE);
    const { app, sent } = await openAsHostedMemex(local, browser);
    await signIn(local, browser, account);
    const usageData = new UsageDataPageObject(screen);
    const dashboard = new LibraryPageObject(app, screen);
    const saveAnywhere = new SaveAnywherePromptPageObject(screen);
    const filters = new FilterSidebarPageObject(app, screen);
    const viewer = new ViewerPageObject(app, screen, browser);
    const notes = new NotesSidebarPageObject(screen);
    const settings = new SettingsPageObject(app, screen);

    await dashboard.goto();
    await expect(usageData.question).toBeVisible({ timeout: 30_000 });
    // Before the answer the page only counts, and never records.
    expect(sent.names()).not.toContain("$snapshot");
    await evidence.capture("question", usageData.question, { scale: 1 });
    // The last filters scroll above it, also where they fit without scrolling.
    await browser.setViewport({ width: 1280, height: 900 });
    await filters.expandFilter("Content Types");
    await filters.expandFilter("Tags");
    await evidence.capture("filters-above-question", usageData.question, {
      layout: true,
    });
    // So does the end of the list, which is below it without the sidebar.
    await browser.setViewport({ width: 1280, height: 560 });
    await filters.collapse();
    await dashboard.cardAge(page.title!).hover();
    await evidence.capture("list-above-question", usageData.question, {
      layout: true,
    });
    await filters.expand();
    await browser.setViewport({ width: 1280, height: 720 });
    // Both cards fit next to each other, except in a small window.
    await expect(saveAnywhere.fromAnywhere).toBeVisible({ timeout: 15_000 });
    await evidence.capture("question-on-dashboard", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 768, height: 720 });
    await expect(saveAnywhere.fromAnywhere).toBeHidden();
    await evidence.capture("question-in-small-window", usageData.question, {
      layout: true,
    });
    await usageData.allow();
    await expect(usageData.question).toBeHidden();
    await expect(saveAnywhere.fromAnywhere).toBeVisible();
    await browser.setViewport({ width: 1280, height: 720 });
    await expect.poll(() => storedConsent(account)).toBe("granted");

    for (const { title } of pages)
      await expect(dashboard.card(title!)).toBeVisible();
    await dashboard.search(SEARCH);
    await expect
      .poll(() => sent.recordedPaths(), { timeout: 30_000 })
      .toContain("/dashboard");
    await viewer.open(page.id);
    await expect(browser).toHaveTitle(page.title!);
    await expect(notes.note(NOTE)).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(() => sent.recordedPaths(), { timeout: 30_000 })
      .toContain("/read/:hidden");
    await settings.openFromDashboard();
    await settings.openPage("Account");
    await expect
      .poll(() => sent.names(), { timeout: 30_000 })
      .toEqual(
        expect.arrayContaining([
          "consent_granted",
          "$pageview",
          "$autocapture",
          "$snapshot",
        ]),
      );

    // One session, so the recording has no gap after the answer.
    const identified = sent.names().filter((name) => name === "$identify");
    expect(identified).toHaveLength(1);

    const text = sent.text();
    expect(SAVED_WORDS.filter((word) => text.includes(word))).toEqual([]);
    for (const secret of [account.id, account.email, page.id])
      expect(text).not.toContain(secret.toLowerCase());

    // A no in the settings ends it at once.
    const choice = settings.switchNamed("Help improve Memex");
    await expect(choice).toBeChecked();
    await evidence.capture("switch-in-settings", settings.dialog);
    const connection = await loseSettingsSaves(browser);
    await choice.click();
    await expect(usageData.failureInSettings).toBeVisible();
    await expect(choice).toBeChecked();
    await evidence.capture("switch-not-saved", settings.dialog);
    await connection.restore();
    await choice.click();
    await expect.poll(() => storedConsent(account)).toBe("denied");
    const stoppedAt = Date.now();
    await settings.close();
    await viewer.open(page.id);
    await expect(notes.note(NOTE)).toBeVisible({
      timeout: 30_000,
    });
    await settings.openFromDashboard();
    await settings.search("tracking");
    await settings.searchResult("Help improve Memex Account").click();
    await expect(choice).not.toBeChecked();
    await expect(usageData.explanationLink).toHaveAttribute(
      "href",
      /^https:\/\/memex\.garden\/privacy#usage$/,
    );
    expect(sent.after(stoppedAt)).toEqual([]);
  });

  test("a new account is counted through the setup, and a no ends that", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create({ state: "new" });
    const { app, sent } = await openAsHostedMemex(local, browser);
    await signIn(local, browser, account);
    const usageData = new UsageDataPageObject(screen);
    const getStarted = new GetStartedPageObject(app, screen);
    const appShell = new AppShellPageObject(app, screen);

    await getStarted.goto();
    await expect(getStarted.agentsStep).toBeVisible({ timeout: 30_000 });
    await getStarted.next();
    await expect(getStarted.extensionStep).toBeVisible();
    await expect
      .poll(
        () =>
          sent
            .events()
            .filter(({ event }) => event === "setup_screen_viewed")
            .map(({ properties }) => properties.screen),
        { timeout: 30_000 },
      )
      .toEqual(["agents", "browser-extension"]);
    for (const { properties } of sent.events())
      expect(properties.$cookieless_mode).toBe(true);

    await evidence.capture("question-on-setup", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1024, height: 720 });
    await evidence.capture("question-on-small-setup", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await usageData.refuse();
    await expect(usageData.question).toBeHidden();
    await expect.poll(() => storedConsent(account)).toBe("denied");
    const stoppedAt = Date.now();
    await getStarted.continueWithoutExtensionButton.click();
    await expect(appShell.accountMenuButton).toBeVisible();
    await browser.reload();
    await expect(appShell.accountMenuButton).toBeVisible();
    await expect(usageData.question).toBeHidden();
    expect(sent.after(stoppedAt)).toEqual([]);
  });

  test("the question waits for the screen after the welcome on a phone", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create({ state: "new" });
    const { app, sent } = await openAsHostedMemex(local, browser);
    await signIn(local, browser, account);
    await browser.setViewport(PHONE_VIEWPORT);
    const usageData = new UsageDataPageObject(screen);
    const getStarted = new GetStartedPageObject(app, screen);

    await getStarted.goto();
    await expect(getStarted.phoneIntroStep).toBeVisible({ timeout: 30_000 });
    // From the first event on, the page knows that it may ask.
    await expect
      .poll(() => sent.names(), { timeout: 30_000 })
      .toContain("setup_screen_viewed");
    await expect(usageData.question).toBeHidden();
    await getStarted.continueButton.click();
    await expect(getStarted.agentsStep).toBeVisible();
    await expect(usageData.question).toBeVisible();
    await evidence.capture("question-on-phone-setup", usageData.question, {
      layout: true,
    });
    // The instructions of an app fill a phone.
    await getStarted.chooseAgent("ChatGPT");
    await expect(usageData.question).toBeHidden();
  });

  test("the question leaves the first save, the chat and the settings within reach on a phone", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const { app, sent } = await openAsHostedMemex(local, browser);
    await signIn(local, browser, account);
    await browser.setViewport(PHONE_VIEWPORT);
    const usageData = new UsageDataPageObject(screen);
    const settings = new SettingsPageObject(app, screen);
    const dashboard = new LibraryPageObject(app, screen);
    const phone = new PhoneDashboardPageObject(app, browser, screen);

    // It would cover the only button of an empty library.
    await app.open("/dashboard");
    await expect
      .poll(() => sent.names(), { timeout: 30_000 })
      .toContain("$pageview");
    await expect(dashboard.emptyLibraryAddContentButton).toBeVisible();
    await expect(usageData.question).toBeHidden();
    for (const url of PAGE_URLS) await savePage(account, url);
    await app.open("/dashboard");
    await expect(usageData.question).toBeVisible({ timeout: 30_000 });
    await evidence.capture("question-on-phone", usageData.question, {
      layout: true,
    });
    // The end of the list scrolls above it.
    await dashboard.endOfResults.click();
    await evidence.capture("list-above-question", usageData.question, {
      layout: true,
    });
    // It would cover the message field of the chat.
    await phone.searchModeButton.click();
    await phone.askYourLibrary.click();
    await expect.poll(() => browser.url()).toContain("/dashboard/ask");
    await expect(usageData.question).toBeHidden();
    await app.open("/dashboard");
    await expect(usageData.question).toBeVisible({ timeout: 30_000 });
    // A choice that was not saved is not a choice.
    const connection = await loseSettingsSaves(browser);
    await usageData.allow();
    await expect(usageData.failure).toBeVisible();
    await evidence.capture("question-not-saved", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await dashboard.goto();
    await usageData.allow();
    await expect(usageData.failure).toBeVisible();
    await evidence.capture("question-not-saved", usageData.question, {
      layout: true,
    });
    await settings.openFromDashboard();
    await settings.openPage("Account");
    await expect(usageData.allowInSettings).toBeVisible();
    await evidence.capture("setting-unanswered", settings.dialog, {
      layout: true,
    });
    await usageData.allowInSettings.click();
    await expect(usageData.failureInSettings).toBeVisible();
    await evidence.capture("setting-not-saved", settings.dialog, {
      layout: true,
    });
    await settings.close();
    await browser.setViewport(PHONE_VIEWPORT);
    await settings.openFromPhoneAccountSheet();
    await settings.openPage("Account");
    // Without an answer the account is counted, so no switch shows "off".
    const choice = settings.switchNamed("Help improve Memex");
    await expect(usageData.allowInSettings).toBeVisible();
    await expect(choice).toBeHidden();
    await evidence.capture("setting-unanswered", settings.dialog, {
      layout: true,
    });
    await usageData.allowInSettings.click();
    await expect(usageData.failureInSettings).toBeVisible();
    // The keyboard goes on from the message, next to the answers.
    await expect(usageData.failureInSettings).toBeFocused();
    await evidence.capture("setting-not-saved", settings.dialog, {
      layout: true,
    });
    await connection.restore();
    await usageData.allowInSettings.click();
    await expect(choice).toBeChecked();
    await evidence.capture("switch-on-phone", settings.dialog, {
      layout: true,
    });
    await expect.poll(() => storedConsent(account)).toBe("granted");
    const lost = await loseSettingsSaves(browser);
    await choice.click();
    await expect(usageData.failureInSettings).toBeVisible();
    await evidence.capture("switch-not-saved", settings.dialog, {
      layout: true,
    });
    await lost.restore();
    await expect(usageData.question).toBeHidden();
  });
});

describe("usage data of a self-hosted Memex", () => {
  test("nothing is sent before a yes, and never the address of the server", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const page = await savePage(account, PAGE_URLS[0]);
    const { app, sent } = await openAsSelfHostedMemex(local, browser);
    await signIn(local, browser, account);
    const usageData = new UsageDataPageObject(screen);
    const dashboard = new LibraryPageObject(app, screen);
    const settings = new SettingsPageObject(app, screen);

    await dashboard.goto();
    await expect(usageData.question).toContainText(
      "“No thanks” sends none of this",
    );
    await expect(dashboard.card(page.title!)).toBeVisible();
    await evidence.capture("self-hosted-question", usageData.question, {
      layout: true,
    });
    // A phone opens the page at this size.
    await browser.setViewport(PHONE_VIEWPORT);
    await dashboard.goto();
    await expect(dashboard.card(page.title!)).toBeVisible();
    await expect(usageData.question).toBeVisible();
    await evidence.capture(
      "self-hosted-question-on-phone",
      usageData.question,
      {
        layout: true,
      },
    );
    await browser.setViewport({ width: 1280, height: 720 });
    await dashboard.goto();
    await settings.openFromAccountMenu();
    await settings.openPage("Account");
    await expect(usageData.allowInSettings).toBeVisible();
    await evidence.capture("self-hosted-setting", settings.dialog, {
      layout: true,
    });
    // The phone layout starts at the first page again.
    await browser.setViewport(PHONE_VIEWPORT);
    await settings.openPage("Account");
    await expect(usageData.allowInSettings).toBeVisible();
    await evidence.capture("self-hosted-setting-on-phone", settings.dialog, {
      layout: true,
    });
    expect(sent.text()).toBe("");

    await usageData.allowInSettings.click();
    await expect.poll(() => storedConsent(account)).toBe("granted");
    await expect(settings.switchNamed("Help improve Memex")).toBeChecked();
    await evidence.capture("self-hosted-switch-on-phone", settings.dialog, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await settings.openPage("Account");
    await evidence.capture("self-hosted-switch", settings.dialog, {
      layout: true,
    });
    await settings.close();
    await dashboard.goto();
    await expect(dashboard.card(page.title!)).toBeVisible();
    await expect
      .poll(() => sent.names(), { timeout: 30_000 })
      .toEqual(
        expect.arrayContaining(["consent_granted", "$pageview", "$snapshot"]),
      );
    await expect
      .poll(() => sent.recordedPaths(), { timeout: 30_000 })
      .toContain("/dashboard");
    const pageViews = sent
      .events()
      .filter(({ event }) => event === "$pageview")
      .map(({ properties }) => properties);
    expect(pageViews.at(-1)).toMatchObject({
      server: "self-hosted",
      $host: "self-hosted",
    });
    const text = sent.text();
    const secrets = [
      "memex.family",
      new URL(local.baseUrl).host,
      account.id,
      account.email,
      page.id,
      "tardigrade",
      "wikipedia",
    ];
    expect(
      secrets.filter((secret) => text.includes(secret.toLowerCase())),
    ).toEqual([]);
  });

  test("the setup asks too, and sends nothing meanwhile", async ({
    app: local,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create({ state: "new" });
    const { app, sent } = await openAsSelfHostedMemex(local, browser);
    await signIn(local, browser, account);
    const usageData = new UsageDataPageObject(screen);
    const getStarted = new GetStartedPageObject(app, screen);
    const appShell = new AppShellPageObject(app, screen);

    await browser.setViewport(PHONE_VIEWPORT);
    await getStarted.goto();
    await expect(getStarted.phoneIntroStep).toBeVisible({ timeout: 30_000 });
    await getStarted.continueButton.click();
    await expect(usageData.question).toBeVisible();
    await evidence.capture("self-hosted-setup-on-phone", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await getStarted.goto();
    await expect(getStarted.agentsStep).toBeVisible({ timeout: 30_000 });
    await expect(usageData.question).toBeVisible();
    await evidence.capture("self-hosted-setup", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1024, height: 720 });
    await evidence.capture("self-hosted-small-setup", usageData.question, {
      layout: true,
    });
    await browser.setViewport({ width: 1280, height: 720 });
    await getStarted.next();
    await usageData.refuse();
    await expect(usageData.question).toBeHidden();
    await expect.poll(() => storedConsent(account)).toBe("denied");
    await getStarted.continueWithoutExtensionButton.click();
    await expect(appShell.accountMenuButton).toBeVisible();
    expect(sent.text()).toBe("");
  });
});
