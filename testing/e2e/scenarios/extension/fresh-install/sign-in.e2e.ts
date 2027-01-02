import { expect } from "e2e";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import { delaySignInLink } from "../../../extension/provider-sign-in-fixtures.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";
import { SignInPageObject } from "../../../page-objects/sign-in-page-object.ts";

const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";

test("a person who signs in on the web with email and password is signed in to the extension too", async ({
  browser,
  screen,
  extension,
  extensionUser,
  extensionDb,
}) => {
  const sessionsBefore = await extensionDb.query<{ id: string }>(
    'select id from memex_auth.session where "userId" = $1',
    [extensionUser.id],
  );

  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await signIn.logInWithEmail(extensionUser.email, extensionUser.password);

  // Persisted: this sign-in created a new session for the account.
  await expect
    .poll(async () => {
      const sessions = await extensionDb.query<{ id: string }>(
        'select id from memex_auth.session where "userId" = $1',
        [extensionUser.id],
      );
      return sessions.filter(
        (session) => !sessionsBefore.some((before) => before.id === session.id),
      ).length;
    })
    .toBeGreaterThan(0);

  // Visible: the web app shows the dashboard of the account.
  const { serverOrigin } = extension.namespace;
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect(screen.getByRole("button", "Open account menu")).toBeVisible({
    timeout: 20_000,
  });

  // Persisted: the extension keeps a session of the same account, and nothing
  // still waits for an answer.
  await expect
    .poll(async () => (await extension.storedServers()).accounts, {
      timeout: 20_000,
    })
    .toEqual({ [serverOrigin]: extensionUser.email });
  const stored = await extension.storedServers();
  expect(stored.active).toBe(serverOrigin);
  expect(stored.hasPendingSignIn).toBe(false);
});

test("the extension works right after a sign-in on the web app, also on a slow connection", async ({
  app,
  browser,
  screen,
  extension,
}) => {
  // A page that opens after the link would tell the extension too.
  let dashboardIsOpen = () => {};
  const dashboard = new Promise<void>((resolve) => (dashboardIsOpen = resolve));
  await delaySignInLink(browser, 1_500, dashboard);
  await extension.closeOnboardingTab();
  const account = await createExtensionTestAccount(extension.namespace);

  const webSignIn = new SignInPageObject(app, screen);
  await webSignIn.goto();
  await webSignIn.openEmailLogIn();
  await webSignIn.signIn(account);
  await expect(browser).toHaveURL(
    `${extension.namespace.serverOrigin}/dashboard`,
    { timeout: 20_000 },
  );
  dashboardIsOpen();

  // The person opens no other Memex page after the sign-in.
  await expect
    .poll(async () => (await extension.storedServers()).accounts, {
      timeout: 20_000,
    })
    .toEqual({ [extension.namespace.serverOrigin]: account.email });
  // Visible: a signed-out person gets no Memex button on a website.
  await extension.openWebsite(browser, PAGE_URL);
});

test("a signed-in person who opens the sign-in page goes on to the dashboard while the link to the extension is still pending", async ({
  app,
  browser,
  screen,
  extension,
}) => {
  let releaseLink = () => {};
  const linkIsReleased = new Promise<void>(
    (resolve) => (releaseLink = resolve),
  );
  await delaySignInLink(browser, 0, linkIsReleased);
  await extension.closeOnboardingTab();
  const account = await createExtensionTestAccount(extension.namespace);
  const dashboard = `${extension.namespace.serverOrigin}/dashboard`;
  const signIn = new SignInPageObject(app, screen);
  await signIn.goto();
  await signIn.openEmailLogIn();
  await signIn.signIn(account);
  await expect(browser).toHaveURL(dashboard, { timeout: 20_000 });

  await signIn.goto();
  await expect(browser).toHaveURL(dashboard, { timeout: 20_000 });
  releaseLink();
});

test("after the sign-in, the onboarding tab the install opened moves on to the dashboard", async ({
  browser,
  screen,
  extension,
  extensionUser,
}) => {
  const { serverOrigin } = extension.namespace;
  const onboarding = `${serverOrigin}/auth?extensionOnboarding=1`;
  await expect
    // oxlint-disable-next-line memex/return-await
    .poll(async () => await extension.openTabUrls(), { timeout: 20_000 })
    .toContain(onboarding);

  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await signIn.logInWithEmail(extensionUser.email, extensionUser.password);

  // The tab of the sign-in shows the dashboard, and so does the onboarding tab.
  await expect(browser).toHaveURL(`${serverOrigin}/dashboard`, {
    timeout: 20_000,
  });
  await expect
    .poll(
      async () => {
        const urls = await extension.openTabUrls();
        return {
          isOnboardingOpen: urls.includes(onboarding),
          dashboards: urls.filter((url) => url === `${serverOrigin}/dashboard`)
            .length,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({ isOnboardingOpen: false, dashboards: 2 });
});

test("a person who finished onboarding and signs in with the extension right after lands on the dashboard, not on Get started", async ({
  browser,
  screen,
  extension,
}) => {
  // Prerequisite: an account made and taken through onboarding moments ago,
  // the way a person who just finished it on the web has one.
  const account = await createExtensionTestAccount(extension.namespace);
  // The page changes its address without a load, so each address is recorded.
  await browser.addInitScript(() => {
    if (!location.protocol.startsWith("http")) return;
    const record = () =>
      sessionStorage.setItem(
        "memex-e2e-paths",
        `${sessionStorage.getItem("memex-e2e-paths") ?? ""}${location.pathname} `,
      );
    record();
    navigation.addEventListener("currententrychange", record);
  });

  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await signIn.logInWithEmail(account.email, account.password);

  // Visible: the sign-in tab shows the dashboard, signed in as the account.
  await expect(browser).toHaveURL(
    `${extension.namespace.serverOrigin}/dashboard`,
    { timeout: 20_000 },
  );
  await expect(screen.getByRole("button", "Open account menu")).toBeVisible({
    timeout: 20_000,
  });
  // ...and it came there directly, not through /get-started.
  const paths = await browser.evaluate(
    () => sessionStorage.getItem("memex-e2e-paths") ?? "",
  );
  expect(paths).toContain("/auth ");
  expect(paths).toContain("/dashboard ");
  expect(paths).not.toContain("/get-started");
});

for (const failure of [
  {
    what: "a wrong password",
    email: "account",
    password: "Wrong-password-123",
  },
  {
    what: "an email without an account",
    email: "no-memex-account-e2e@testing.memex.garden",
    password: "Wrong-password-123",
  },
]) {
  test(`a sign-in with ${failure.what} is refused and starts no session, also in the extension`, async ({
    browser,
    screen,
    extension,
    extensionUser,
    extensionDb,
  }) => {
    const email =
      failure.email === "account" ? extensionUser.email : failure.email;
    const sessionsBefore = await extensionDb.query<{ id: string }>(
      'select id from memex_auth.session where "userId" = $1',
      [extensionUser.id],
    );

    await extension.openAuth(browser);
    const signIn = new ExtensionSignInPageObject(screen);
    await expect(signIn.heading).toBeVisible();
    await signIn.logInWithEmail(email, failure.password);

    // Visible: the refusal, on the same sign-in screen.
    await expect(signIn.error).toHaveText("Invalid email or password");
    await expect(signIn.logIn).toBeVisible();
    await expect(browser).toHaveURL(`${extension.namespace.serverOrigin}/auth`);

    // Persisted: no session was created for the account.
    const sessionsAfter = await extensionDb.query<{ id: string }>(
      'select id from memex_auth.session where "userId" = $1',
      [extensionUser.id],
    );
    expect(sessionsAfter.map((row) => row.id).sort()).toEqual(
      sessionsBefore.map((row) => row.id).sort(),
    );
    expect((await extension.storedServers()).accounts).toEqual({});
  });
}
