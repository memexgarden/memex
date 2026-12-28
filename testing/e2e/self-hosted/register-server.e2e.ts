import { expect } from "e2e";
import { ExtensionServersPageObject } from "../page-objects/extension-servers-page-object.ts";
import { SignUpPageObject } from "../page-objects/sign-up-page-object.ts";
import { test } from "./fixtures.ts";

test("the first person of a new server makes the admin account and adds the server to the extension", async ({
  app,
  browser,
  screen,
  extension,
  journey,
}) => {
  const { serverOrigin } = extension.namespace;
  const signUp = new SignUpPageObject(app, screen);
  await signUp.goto();
  // On Railway the operator already named the admin, who signs up like others.
  if (process.env.E2E_SELF_HOSTED_ADMIN_EMAIL) {
    await signUp.openEmailSignUp();
    await signUp.signUp(journey);
    await expect(signUp.firstOnboardingStep).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(signUp.adminHeading).toBeVisible({ timeout: 15_000 });
    await signUp.createAdmin(journey);
    await expect(signUp.adminSetupStep).toBeVisible({ timeout: 30_000 });
  }

  await extension.openOptions(browser, "instances");
  const servers = new ExtensionServersPageObject(screen);
  await expect(servers.heading).toBeVisible();
  await servers.add(serverOrigin);

  await extension.waitForUnload();
});
