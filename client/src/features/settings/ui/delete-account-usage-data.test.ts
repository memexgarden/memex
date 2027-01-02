import { expect, test } from "vitest";
import {
  DECIDED,
  setupUsageDataAccount,
} from "@/features/core/tests/test-usage-data-account";
import { createSettingsLogic } from "./test-settings-logic";

/**
 * The settings with the real sign-in and usage data of an account. The server
 * gets the request to delete the account, and does not answer.
 */
async function setup(options?: Parameters<typeof setupUsageDataAccount>[0]) {
  const account = await setupUsageDataAccount(options);
  const settings = createSettingsLogic({
    user: { id: account.first.user.id, entitlements: {} },
  });
  const modules = { auth: account.auth, productAnalytics: account.logic };
  Object.assign(settings.bgModules, modules);
  await settings.logic.initialize();
  account.outside.hold("function.delete-user-account");
  return {
    ...account,
    modules: settings.bgModules,
    deleteAccount: () => {
      settings.logic.showDeleteAccountConfirmation();
      settings.logic.setDeleteAccountConfirmationText("Delete");
      return settings.logic.confirmDeleteAccount();
    },
    isAtServer: () =>
      account.outside.trace.some((call) =>
        call.includes("delete-user-account"),
      ),
  };
}

test.each(["granted", undefined] as const)(
  "an account that said %s sends nothing more before the server deletes it",
  async (choice) => {
    const t = await setup({ choice, beforeAnswer: "connected" });
    await expect
      .poll(() => t.analytics.accesses.at(-1)?.mode)
      .toBe("identified");
    void t.deleteAccount();
    await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
    const endedAt = Date.now();
    await expect.poll(t.isAtServer, { timeout: 8_000 }).toBe(true);
    // The library sends what it still holds within 3 seconds.
    expect(Date.now() - endedAt).toBeGreaterThan(3_000);
    // The other devices of the account follow this.
    expect(await t.storedChoice()).toMatchObject({ consent: "denied" });
    expect(t.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  },
  15_000,
);

test.each([
  ["said no", { choice: "denied" }],
  ["is no longer measured", { choice: "granted", firstDaysEndInMs: -1 }],
] as const)(
  "the deletion of an account that %s changes no answer",
  async (_account, options) => {
    const t = await setup(options);
    void t.deleteAccount();
    await expect.poll(t.isAtServer).toBe(true);
    expect(await t.storedChoice()).toMatchObject({
      consent: options.choice,
      decidedAt: DECIDED,
    });
  },
);

test("an account that cannot save the end is deleted too, and this page sends nothing more", async () => {
  const t = await setup({ choice: "granted" });
  await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("identified");
  const kept = t.keptInBrowser();
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  void t.deleteAccount();
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  const endedAt = Date.now();
  // The other tabs read there what the account says, which is still yes.
  await expect.poll(t.keptInBrowser).toBe(kept);
  // The profile of the account changes elsewhere, and loads again here.
  const loaded: unknown[] = [];
  t.auth.events.listen((event) => {
    if (event.type === "authStateChanged") loaded.push(event.user?.id);
  });
  const { id } = t.first.user;
  await t.sql.query(
    "update public.user_profiles set updated_at = now() + interval '1 minute' where id = $1",
    [id],
  );
  await t.auth.getCurrentUser();
  await expect.poll(() => loaded).toEqual([id]);
  expect(t.isAtServer()).toBe(false);
  await expect.poll(t.isAtServer, { timeout: 8_000 }).toBe(true);
  expect(Date.now() - endedAt).toBeGreaterThan(3_000);
  const modes = t.analytics.accesses.map(({ mode }) => mode);
  const [, ...afterEnd] = modes.slice(modes.lastIndexOf("identified"));
  // The no, the yes from before, and the profile.
  expect(afterEnd.length).toBeGreaterThan(2);
  expect(new Set(afterEnd)).toEqual(new Set(["off"]));
}, 15_000);

test("the deletion gives no answer for an account that signs in meanwhile", async () => {
  const t = await setup();
  await t.signIn(t.second);
  await expect
    .poll(async () => (await t.logic.getStatus()).canChoose)
    .toBe(true);
  await t.deleteAccount();
  expect(t.isAtServer()).toBe(false);
  expect(await t.storedChoice(t.second)).toBeNull();
  expect(await t.storedChoice()).toBeNull();
});
