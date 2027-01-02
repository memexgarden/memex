import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  signIn,
  test,
  type BackendProbe,
  type TestAccount,
} from "../../fixtures.ts";
import { openAsSelfHostedMemex } from "../../fixtures-hosted.ts";
import { AppShellPageObject } from "../../page-objects/app-shell-page-object.ts";
import { GetStartedPageObject } from "../../page-objects/get-started-page-object.ts";

interface OnboardingPath {
  status?: string;
  progress?: Record<string, string>;
}

async function onboardingPath(
  backend: BackendProbe,
  account: TestAccount,
): Promise<OnboardingPath | null> {
  const [profile] = await backend.rows<{
    onboarding_path: OnboardingPath | null;
  }>(account, "user_profiles", {
    id: `eq.${account.id}`,
    select: "onboarding_path",
  });
  return profile?.onboarding_path ?? null;
}

describe("get started", () => {
  test("offers a local MCP command for a private address", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create({ state: "new" });
    await signIn(app, browser, account);
    const setup = new GetStartedPageObject(app, screen);
    await setup.openAgentsStep();
    await expect(setup.agentsStep).toBeVisible({ timeout: 30_000 });
    await evidence.capture("private-choices", setup.agentsStep, {
      layout: true,
    });
    await expect(setup.text(/Cloud connectors need/)).toBeVisible();
    for (const name of ["Claude", "ChatGPT", "Grok"]) {
      await expect(setup.agent(name)).toBeHidden();
    }
    await setup.chooseAgent("Claude Code");
    const url = new URL("/api/mcp", app.baseUrl).href;
    const command = `claude mcp add --transport http memex '${url}'`;
    await expect(setup.prompt).toBeVisible();
    await evidence.capture("private-prompt", setup.prompt, { layout: true });
    await setup.copyButton.click();
    await expect
      .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
      .toContain(command);
    expect(await setup.prompt.inputValue()).toContain("SSH tunnel");
    await setup.details.click();
    await expect(setup.mcpUrl).toHaveValue(url);
    await expect(setup.command).toHaveValue(command);
    await evidence.capture("private-details", setup.mcpUrl, { layout: true });
  });

  test("keeps cloud MCP connectors for a public HTTPS address", async ({
    app: local,
    browser,
    screen,
    accounts,
  }) => {
    const account = await accounts.create({ state: "new" });
    const { app } = await openAsSelfHostedMemex(local, browser);
    await signIn(local, browser, account);
    const setup = new GetStartedPageObject(app, screen);
    await setup.openAgentsStep();
    await expect(setup.agentsStep).toBeVisible({ timeout: 30_000 });
    await expect(setup.agent("ChatGPT")).toBeVisible();
    await expect(setup.agent("Grok")).toBeVisible();
    await setup.chooseAgent("Claude");
    await setup.details.click();
    await expect(setup.mcpUrl).toHaveValue(
      new URL("/api/mcp", app.baseUrl).href,
    );
    await expect(setup.text(/Add custom connector/)).toBeVisible();
  });

  test("goes through the agents and extension steps to the dashboard", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create({ state: "new" });
    const before = await onboardingPath(backend, account);
    expect(before?.progress?.questionnaire).toBeUndefined();
    await signIn(app, browser, account);
    const getStarted = new GetStartedPageObject(app, screen);
    const appShell = new AppShellPageObject(app, screen);
    await getStarted.goto();
    // A new account's first visit waits for the account's setup.
    await expect(getStarted.agentsStep).toBeVisible({ timeout: 30_000 });

    await getStarted.next();
    await expect(getStarted.extensionStep).toBeVisible();
    await getStarted.continueWithoutExtensionButton.click();

    await expect(appShell.accountMenuButton).toBeVisible();
    await expect
      .poll(async () => {
        const after = await onboardingPath(backend, account);
        return after?.progress?.questionnaire;
      })
      .toEqual(expect.any(String));
    // The dashboard stays the start page after a reload.
    await browser.reload();
    await expect(appShell.accountMenuButton).toBeVisible();
    await expect(getStarted.agentsStep).toBeHidden();
  });

  test("a reload right after finishing stays on the dashboard", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create({ state: "new" });
    await signIn(app, browser, account);
    const getStarted = new GetStartedPageObject(app, screen);
    const appShell = new AppShellPageObject(app, screen);
    await getStarted.goto();
    await expect(getStarted.agentsStep).toBeVisible({ timeout: 30_000 });
    await getStarted.next();
    await getStarted.continueWithoutExtensionButton.click();
    await expect(browser).toHaveURL(/\/dashboard\/search/);

    // The user reloads at once, before the dashboard has refreshed
    // anything: the app still knows the steps are done.
    await browser.reload();

    await expect(appShell.accountMenuButton).toBeVisible();
    await expect(browser).toHaveURL(/\/dashboard\/search/);
    await expect(getStarted.extensionStep).toBeHidden();
    const after = await onboardingPath(backend, account);
    expect(after?.progress?.questionnaire).toEqual(expect.any(String));
  });

  test("goes back from the extension step to the agents step", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create({ state: "new" });
    await signIn(app, browser, account);
    const getStarted = new GetStartedPageObject(app, screen);
    await getStarted.goto();
    await expect(getStarted.agentsStep).toBeVisible({ timeout: 30_000 });
    await getStarted.next();
    await expect(getStarted.extensionStep).toBeVisible();

    await getStarted.previous();

    await expect(getStarted.agentsStep).toBeVisible();
    // Going back does not finish the steps.
    const after = await onboardingPath(backend, account);
    expect(after?.progress?.questionnaire).toBeUndefined();
    await getStarted.next();
    await expect(getStarted.extensionStep).toBeVisible();
  });

  test("works on a phone-sized screen", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create({ state: "new" });
    await signIn(app, browser, account);
    await browser.setViewport({ width: 390, height: 844 });
    const getStarted = new GetStartedPageObject(app, screen);
    const appShell = new AppShellPageObject(app, screen);
    await getStarted.goto();
    await expect(getStarted.phoneIntroStep).toBeVisible({ timeout: 30_000 });
    await getStarted.continueButton.click();

    // Phones skip the browser extension step, so the agents step finishes.
    await expect(getStarted.agentsStep).toBeVisible();
    await getStarted.finishButton.click();

    await expect(appShell.addContentButton.first()).toBeVisible();
    await expect(getStarted.agentsStep).toBeHidden();
    const after = await onboardingPath(backend, account);
    expect(after?.progress?.questionnaire).toEqual(expect.any(String));
  });
});
