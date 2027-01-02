import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { createSelfHostedAnalyticsId } from "@app/common/features/product-analytics/utils/analytics-id";
import { Effect } from "effect";
import { expect, test, vi } from "vitest";
import type { AnalyticsAccess } from "../services/types";
import { answerInOtherTab } from "../storage/test-other-tab";
import {
  codeOf,
  DECIDED,
  setupUsageDataAccount,
} from "@/features/core/tests/test-usage-data-account";

const FIRST_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const VISITOR: AnalyticsAccess = { mode: "anonymous", endsAt: null };

const webCrypto = new CryptoService(globalThis.crypto);
test("a visitor is counted without an ID, and not asked", async () => {
  const { logic, analytics, keptInBrowser } = await setupUsageDataAccount({
    account: null,
  });
  await expect.poll(() => analytics.accesses).toEqual([VISITOR]);
  expect(keptInBrowser()).toBe("");
  expect(await logic.getStatus()).toEqual({
    canChoose: false,
    consent: null,
    shouldAsk: false,
    beforeAnswer: "counted",
  });
  await expect(logic.setConsent("granted")).rejects.toThrow("Sign in");
});

test("a guest of a shared link is counted without an ID, and has no choice", async () => {
  const { logic, analytics } = await setupUsageDataAccount({
    account: "guest",
  });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual(VISITOR);
  expect(await logic.getStatus()).toMatchObject({
    canChoose: false,
    shouldAsk: false,
  });
});

test("a new account is asked, and counted for 14 days without a trace in the browser", async () => {
  const { logic, analytics, keptInBrowser, sql, first } =
    await setupUsageDataAccount();
  const { rows } = await sql.query<{ created_at: string }>(
    "select created_at from public.user_profiles where id = $1",
    [first.user.id],
  );
  expect(analytics.accesses.at(-1)).toEqual({
    mode: "anonymous",
    endsAt: new Date(rows[0].created_at).getTime() + FIRST_DAYS_MS,
  });
  expect(await logic.getStatus()).toMatchObject({ shouldAsk: true });
  expect(keptInBrowser()).toBe("");
});

test("a self-hosted server asks a new account, and sends nothing before a yes", async () => {
  const { logic, analytics, keptInBrowser, auth, storedChoice } =
    await setupUsageDataAccount({ server: "self-hosted" });
  expect(await logic.getStatus()).toMatchObject({
    shouldAsk: true,
    beforeAnswer: "nothing",
  });
  await logic.track({ name: "install_clicked" });
  await logic.setConsent("granted");
  const modes = analytics.accesses.map(({ mode }) => mode);
  expect(modes.slice(0, -1).every((mode) => mode === "off")).toBe(true);
  // The code comes from a random key, which only this account has.
  const readKey = async () =>
    ((await storedChoice()) as { deletionKey: string }).deletionKey;
  const key = await readKey();
  const yes = {
    mode: "identified",
    analyticsId: await Effect.runPromise(
      createSelfHostedAnalyticsId(webCrypto, key),
    ),
  };
  expect(analytics.accesses.at(-1)).toMatchObject(yes);
  await logic.setConsent("denied");
  await logic.setConsent("granted");
  expect(await readKey()).toBe(key);
  expect(analytics.accesses.at(-1)).toMatchObject(yes);
  // Without an account, the same browser sends nothing again.
  await auth.signOut();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(keptInBrowser()).toBe("");
});

test("nothing of an account is measured after its first 14 days, also after a yes", async () => {
  const { logic, analytics, keptInBrowser, first } =
    await setupUsageDataAccount({ choice: "granted", firstDaysEndInMs: 2_000 });
  const code = await codeOf(first.user.id);
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
  expect(keptInBrowser()).toContain(code);
  expect(await logic.getStatus()).toMatchObject({ canChoose: true });
  await expect
    .poll(() => analytics.accesses.at(-1), { timeout: 5_000 })
    .toEqual({ mode: "off" });
  expect(await logic.getStatus()).toMatchObject({
    canChoose: false,
    shouldAsk: false,
  });
  expect(keptInBrowser()).not.toContain(code);
});

test("a yes is stored with the other settings and then applied", async () => {
  const { logic, analytics, storedSettings, storedChoice, first } =
    await setupUsageDataAccount();
  const before = await storedSettings();
  await logic.setConsent("granted");
  expect(await storedChoice()).toMatchObject({ consent: "granted" });
  expect(await storedSettings()).toMatchObject(before);
  expect(analytics.accesses.at(-1)).toMatchObject({
    mode: "identified",
    analyticsId: await codeOf(first.user.id),
  });
  expect(analytics.events).toEqual([{ name: "consent_granted" }]);
});

test("a no is stored, and the browser keeps no code of the account", async () => {
  const { logic, analytics, storedChoice, keptInBrowser, first } =
    await setupUsageDataAccount({ choice: "granted" });
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
  await logic.setConsent("denied");
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(keptInBrowser()).toContain("denied");
  expect(keptInBrowser()).not.toContain(await codeOf(first.user.id));
});

test.each([
  ["granted", VISITOR],
  ["denied", { mode: "off" }],
] as const)(
  "after the sign-out of an account that chose %s",
  async (choice, access) => {
    const { auth, analytics, keptInBrowser, first } =
      await setupUsageDataAccount({ choice });
    await auth.signOut();
    await expect.poll(() => analytics.accesses.at(-1)).toEqual(access);
    expect(keptInBrowser()).not.toContain(await codeOf(first.user.id));
  },
);

test("another account never gets the choice of the one before", async () => {
  const { signIn, expectAccount, second, analytics, storedChoice } =
    await setupUsageDataAccount({ choice: "granted" });
  await signIn(second);
  await expectAccount(second.user.id);
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
  expect(await storedChoice(second)).toBeNull();
});

test("nothing is sent while the profile of a new session is missing", async () => {
  const { auth, logic, signIn, failRequests, second, analytics } =
    await setupUsageDataAccount({ choice: "granted" });
  const names = ["user_profiles", "memex_get_page_user_profile"];
  const answers = names.map((name) => failRequests(name));
  await signIn(second).catch(() => undefined);
  await expect
    .poll(() => analytics.accesses.at(-1))
    .toEqual({ mode: "paused", keepsVisitor: false });
  await logic.track({ name: "install_clicked" });
  expect(analytics.events).toEqual([]);
  expect(await logic.getStatus()).toMatchObject({ canChoose: false });

  for (const answer of answers) answer();
  await auth.getCurrentUser();
  await expect
    .poll(() => analytics.events)
    .toEqual([{ name: "install_clicked" }]);
  expect(analytics.accesses.at(-1)?.mode).toBe("anonymous");
});

test("a no on another device stops everything", async () => {
  const { modules, storage, storeConfig, analytics } =
    await setupUsageDataAccount({ choice: "granted" });
  await storeConfig({ consent: "denied", decidedAt: DECIDED });
  storage.user.clearUserCache();
  await modules.settings.refreshSettings();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a yes counts when it is stored, and older settings do not undo it", async () => {
  const { logic, modules, holdRequests, analytics } =
    await setupUsageDataAccount();
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const choosing = logic.setConsent("granted");
  await expect.poll(() => saves).toHaveLength(1);
  await modules.settings.refreshSettings();
  // The question stays away meanwhile, but nothing is sent for the account yet.
  expect(await logic.getStatus()).toMatchObject({
    consent: "granted",
    shouldAsk: false,
  });
  expect(new Set(analytics.accesses.map(({ mode }) => mode))).toEqual(
    new Set(["anonymous"]),
  );
  saves[0].release();
  await choosing;
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
});

test("another setting saved by an older page does not undo a no", async () => {
  const { auth, logic, modules, storedChoice } = await setupUsageDataAccount({
    choice: "granted",
  });
  const older = (await auth.getCachedCurrentUser())!.settings!;
  await logic.setConsent("denied");
  const denied = await storedChoice();
  await modules.settings.updateSettings({
    ...older,
    hideScrollbars: { ...older.hideScrollbars, config: { enabled: true } },
  });
  expect(await storedChoice()).toEqual(denied);
});

test("a no holds when the settings cannot be read again after it", async () => {
  const {
    auth,
    logic,
    cloud,
    services,
    analytics,
    storedChoice,
    usedAccounts,
  } = await setupUsageDataAccount({ choice: "granted" });
  cloud.setMockResponse("get-current-user-settings", async () => {
    throw new Error("offline");
  });
  const captureError = vi.spyOn(services.errorHandling, "captureError");
  await logic.setConsent("denied");
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(captureError).toHaveBeenCalled();
  // The account has it, whatever the page could read afterwards.
  // The page still has the settings from before the choice.
  const user = await auth.getCachedCurrentUser();
  await auth.events.emit({
    type: "authStateChanged",
    user,
    hasAuthSession: true,
  });
  expect((await usedAccounts()).memory).toBe(user!.id);
  expect(user!.settings!.productAnalytics.config.consent).toBe("granted");
  await new Promise((done) => setTimeout(done, 50));
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a choice that cannot be stored is undone and fails", async () => {
  const { logic, holdRequests, analytics, storedChoice } =
    await setupUsageDataAccount();
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const choosing = logic.setConsent("granted");
  const failed = expect(choosing).rejects.toThrow();
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  await failed;
  expect(await storedChoice()).toBeNull();
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain(
    "identified",
  );
  expect(await logic.getStatus()).toMatchObject({
    consent: null,
    shouldAsk: true,
  });
});

test("nothing is sent for the account before while the next one loads", async () => {
  const { logic, signIn, second, holdRequests, analytics } =
    await setupUsageDataAccount({ choice: "granted" });
  const applied = analytics.accesses.length;
  const profiles = holdRequests("POST", ["memex_get_page_user_profile"]);
  const settings = holdRequests("GET", ["user_profiles"]);
  const signingIn = signIn(second);
  await expect.poll(() => profiles.length).toBeGreaterThan(0);
  await new Promise((done) => setTimeout(done, 50));
  expect(analytics.accesses.slice(applied)).toEqual([
    { mode: "paused", keepsVisitor: false },
  ]);
  await logic.track({ name: "install_clicked" });
  expect(analytics.events).toEqual([]);

  await expect
    .poll(() => {
      for (const read of [...profiles, ...settings]) read.release();
      return analytics.events;
    })
    .toEqual([{ name: "install_clicked" }]);
  await signingIn;
  expect(analytics.accesses.at(-1)?.mode).toBe("anonymous");
});

test("a no of another device holds against settings from before it", async () => {
  const { auth, logic, modules, storage, storeConfig, analytics } =
    await setupUsageDataAccount();
  const older = await auth.getCachedCurrentUser();
  await logic.setConsent("granted");
  await storeConfig({ consent: "denied", decidedAt: new Date().toISOString() });
  storage.user.clearUserCache();
  await modules.settings.refreshSettings();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  const applied = analytics.accesses.length;
  await auth.events.emit({
    type: "authStateChanged",
    user: older,
    hasAuthSession: true,
  });
  await expect
    .poll(() => analytics.accesses.slice(applied))
    .toEqual([{ mode: "off" }]);
});

test("a no holds when the account comes back with older settings", async () => {
  const { auth, logic, signIn, first, second, expectAccount, analytics } =
    await setupUsageDataAccount({ choice: "granted" });
  const older = await auth.getCachedCurrentUser();
  await logic.setConsent("denied");
  await signIn(second);
  await expectAccount(second.user.id);
  await logic.setConsent("granted");
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
  const applied = analytics.accesses.length;
  await signIn(first);
  await expectAccount(first.user.id);
  await auth.events.emit({
    type: "authStateChanged",
    user: older,
    hasAuthSession: true,
  });
  await expect
    .poll(() => logic.getStatus())
    .toMatchObject({ canChoose: true, consent: "denied" });
  await new Promise((done) => setTimeout(done, 50));
  const modes = analytics.accesses.slice(applied).map(({ mode }) => mode);
  const sinceSwitch = modes.slice(modes.indexOf("paused") + 1);
  expect(new Set(sinceSwitch)).toEqual(new Set(["off"]));
});

test("a second choice during a save counts, in this order", async () => {
  const { logic, analytics, holdRequests, storedChoice } =
    await setupUsageDataAccount();
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const yes = logic.setConsent("granted");
  await expect.poll(() => saves).toHaveLength(1);
  const no = logic.setConsent("denied");
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(saves).toHaveLength(1);
  saves[0].release();
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await Promise.all([yes, no]);
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(analytics.events).toEqual([]);
});

test("a library that loads late sends no event of the next account under the code of the one before", async () => {
  const { auth, logic, signIn, second, expectAccount, analytics } =
    await setupUsageDataAccount({ choice: "granted" });
  const started = analytics.order.length;
  const loaded = Promise.withResolvers<void>();
  analytics.answer = loaded.promise;
  await auth.events.emit({
    type: "authStateChanged",
    user: await auth.getCachedCurrentUser(),
    hasAuthSession: true,
  });
  await expect.poll(() => analytics.order.slice(started)).toHaveLength(1);
  analytics.answer = Promise.resolve();
  await signIn(second);
  await expectAccount(second.user.id);
  await logic.track({ name: "install_clicked" });
  loaded.resolve();
  await expect
    .poll(() => analytics.order.slice(started))
    .toEqual(["identified", "paused", "anonymous", "install_clicked"]);
});

test("events of an account that never finished to sign in are dropped", async () => {
  const { auth, logic, analytics } = await setupUsageDataAccount();
  const user = await auth.getCachedCurrentUser();
  await auth.events.emit({
    type: "accountChangeStarted",
    replacesAccount: true,
  });
  await logic.track({ name: "install_clicked" });
  await auth.events.emit({
    type: "accountChangeStarted",
    replacesAccount: true,
  });
  await logic.track({ name: "install_popup_blocked" });
  await auth.events.emit({
    type: "authStateChanged",
    user,
    hasAuthSession: true,
  });
  await expect
    .poll(() => analytics.events)
    .toEqual([{ name: "install_popup_blocked" }]);
});

test("a choice is stored, also when a blocker refuses PostHog", async () => {
  const { logic, analytics, storedChoice } = await setupUsageDataAccount();
  analytics.answer = Promise.reject(new TypeError("Failed to fetch"));
  await logic.setConsent("denied");
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(await logic.getStatus()).toMatchObject({ consent: "denied" });
});

test("a no that follows a yes counts, also when the code of the yes comes late", async () => {
  const { logic, analytics, accountCode, storedChoice } =
    await setupUsageDataAccount();
  const ready = Promise.withResolvers<void>();
  accountCode.ready = ready.promise;
  const yes = logic.setConsent("granted");
  const no = logic.setConsent("denied");
  ready.resolve();
  await Promise.all([yes, no]);
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a no needs no code of the account", async () => {
  const { logic, analytics, accountCode, storedChoice } =
    await setupUsageDataAccount();
  accountCode.ready = Promise.reject(new Error("no digest"));
  await expect(logic.setConsent("granted")).rejects.toThrow("no digest");
  expect(await storedChoice()).toBeNull();
  await logic.setConsent("denied");
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
});
