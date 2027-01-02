/**
 * Native `test` with the shared prerequisite fixtures (accounts, row probes)
 * from testing/e2e/fixtures.ts, plus the native setup steps.
 *
 * Signing in through the app is slow on a phone, so the tests of one run share
 * one account and one signed-in app. `account` has an empty library at the
 * start of each test. The runner starts a new worker after a file with a
 * failed test, so the next file gets a new account and a fresh install.
 *
 * The app under test is a build from testing/e2e/mobile/scripts/build-app.mjs
 * (`E2E_MOBILE_APP_PATH`), whose default instance is the E2E namespace stack.
 */
import { test as base, type Device } from "@e2e-dev/mobile";
import type { App, Screen } from "e2e";
import { expect } from "e2e";
import {
  prerequisiteFixtures,
  type Accounts,
  type BackendProbe,
  type TestAccount,
} from "../fixtures.ts";
import { requireOk, userHeaders } from "../fixtures-backend.ts";
import { MobileDashboardPageObject } from "../page-objects/mobile/mobile-dashboard-page-object.ts";
import { MobileSignInPageObject } from "../page-objects/mobile/mobile-sign-in-page-object.ts";

export { savePage, type TestAccount } from "../fixtures.ts";

/** The account of this worker, and whether the installed app is signed in to it. */
let sharedAccount: TestAccount | undefined;
let signedIn = false;

/** Deletes everything that an earlier test saved, with the app's own calls. */
async function emptyLibrary(
  backend: BackendProbe,
  account: TestAccount,
): Promise<void> {
  const headers = await userHeaders(account);
  const entries = await backend.rows<{ content_id: string }>(
    account,
    "user_content_entities",
    { select: "content_id" },
  );
  for (const { content_id: pageId } of entries) {
    // This also deletes the notes and highlights on the page.
    await requireOk("/api/v1/functions/delete-content-entity", {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: "page", pageId }),
      operation: "Saved page deletion",
    });
  }
  await requireOk(
    `/api/v1/rest/user_tags?user_id=eq.${account.id}&type=eq.tag`,
    {
      method: "DELETE",
      headers: { ...headers, prefer: "return=minimal" },
      operation: "Tag deletion",
    },
  );
  const left = {
    pages: await backend.rows(account, "user_content_entities"),
    tags: await backend.rows(account, "user_tags", { type: "eq.tag" }),
    notes: await backend.rows(account, "content_entities", {
      type: "eq.annotation",
      user_id: `eq.${account.id}`,
    }),
  };
  for (const [name, rows] of Object.entries(left)) {
    if (rows.length > 0) {
      throw new Error(`The shared account still has ${rows.length} ${name}.`);
    }
  }
}

export const test = base.extend<{
  accounts: Accounts;
  backend: BackendProbe;
  account: TestAccount;
}>({
  ...prerequisiteFixtures,
  account: async ({ accounts, backend }, use) => {
    // Outside a disposable namespace, `accounts` deletes the account after its
    // test.
    if (sharedAccount && !(await accounts.find(sharedAccount.email))) {
      sharedAccount = undefined;
      signedIn = false;
    }
    if (sharedAccount) await emptyLibrary(backend, sharedAccount);
    else sharedAccount = await accounts.create();
    await use(sharedAccount);
  },
});

/** Installs the build again, so the app starts with no data and no session. */
export async function freshInstall(app: App, device: Device): Promise<void> {
  const appPath = process.env.E2E_MOBILE_APP_PATH;
  if (!appPath) throw new Error("Set E2E_MOBILE_APP_PATH to the app build.");
  signedIn = false;
  await device.installApp(appPath, { reinstall: true });
  // iOS keeps the keychain across a reinstall; Android removes the app's
  // storage with it (and has no keychain call).
  if (platform === "ios") await device.clearKeychain();
  await app.open();
}

/**
 * Call it at the end of a test that signed `account` in through the app, so
 * the next tests start signed in.
 */
export function keepSignedIn(): void {
  signedIn = true;
}

/**
 * Setup for scenarios whose action is not the sign-in: the app starts again on
 * the dashboard, signed in to `account`. It installs the app and signs in only
 * when no earlier test of the worker signed in to this account.
 */
export async function launchSignedIn(
  app: App,
  device: Device,
  screen: Screen,
  account: TestAccount,
): Promise<void> {
  if (signedIn) {
    await app.restart();
  } else {
    await freshInstall(app, device);
    const signInPage = new MobileSignInPageObject(screen, device);
    await signInPage.openEmailLogIn();
    await signInPage.signIn(account);
  }
  await expect(new MobileDashboardPageObject(screen).searchField).toBeVisible({
    timeout: 60_000,
  });
  keepSignedIn();
}

/** The platform this run targets (`E2E_MOBILE_PLATFORM`, set for the template config). */
export const platform: "ios" | "android" =
  process.env.E2E_MOBILE_PLATFORM === "android" ? "android" : "ios";

/** The app's bundle id (iOS) or package (Android). */
export const appId =
  platform === "android" ? "garden.memex.mobile" : "garden.memex.go.main";
