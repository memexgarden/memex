import { expect } from "e2e";
import { SignUpPageObject } from "../page-objects/sign-up-page-object.ts";
import { test } from "./fixtures.ts";

test("the first person of a new server makes the admin account and adds the server to the extension", async ({
  app,
  screen,
  extension,
  journey,
}) => {
  const { serverOrigin } = extension.namespace;
  const signUp = new SignUpPageObject(app, screen);
  await signUp.goto();
  // On Railway the operator already named the admin, who signs up like others.
  const isNamedAdmin = Boolean(process.env.E2E_SELF_HOSTED_ADMIN_EMAIL);
  if (isNamedAdmin) {
    await signUp.openEmailSignUp();
    await signUp.signUp(journey);
  } else {
    await expect(signUp.adminHeading).toBeVisible({ timeout: 15_000 });
    await signUp.createAdmin(journey);
  }

  const prompt = await extension.activateConnectPrompt();
  await expect.poll(() => prompt.requestHeading.isVisible()).toBe(true);
  await expect.poll(() => prompt.address(serverOrigin).isVisible()).toBe(true);
  await prompt.accept.click();

  await expect(
    isNamedAdmin ? signUp.firstOnboardingStep : signUp.adminSetupStep,
  ).toBeVisible({ timeout: 30_000 });
  await extension.waitForUnload();
});
