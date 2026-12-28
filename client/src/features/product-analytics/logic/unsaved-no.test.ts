import { expect, test } from "vitest";
import {
  DECIDED,
  setupUsageDataAccount,
} from "@/features/core/tests/test-usage-data-account";
import { answerInOtherTab } from "../storage/test-other-tab";

type Setup = Awaited<ReturnType<typeof setupUsageDataAccount>>;

const getModes = ({ accesses }: Setup["analytics"]) =>
  new Set(accesses.map(({ mode }) => mode));

/** The settings that a page reads can be old. */
const readSettingsAgain = async ({ auth }: Pick<Setup, "auth">) =>
  auth.events.emit({
    type: "authStateChanged",
    user: await auth.getCachedCurrentUser(),
    hasAuthSession: true,
  });

const noOf = async (
  { auth }: Pick<Setup, "auth">,
  choice: { isUnsaved: boolean; isSignedOut?: boolean },
) => {
  const user = await auth.getCachedCurrentUser();
  return {
    consent: "denied",
    decidedAt: new Date().toISOString(),
    account: choice.isSignedOut ? null : { createdAt: user!.created_at },
    isUnsaved: choice.isUnsaved,
  };
};

test.each([
  ["a yes", "granted", true],
  ["no answer", undefined, true],
  ["a yes in the extension, which keeps nothing,", "granted", false],
] as const)(
  "a no that cannot be saved fails, and %s counts again",
  async (_before, choice, hasBrowserStorage) => {
    const t = await setupUsageDataAccount({ choice, hasBrowserStorage });
    const mode = choice ? "identified" : "anonymous";
    await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe(mode);
    const saves = t.holdRequests("PATCH", ["user_profiles"]);
    const isSaved = t.logic.setConsent("denied").then(
      () => true,
      () => false,
    );
    await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
    await expect.poll(() => saves).toHaveLength(1);
    saves[0].fail();
    expect(await isSaved).toBe(false);
    expect(await t.logic.getStatus()).toMatchObject({
      consent: choice ?? null,
      shouldAsk: !choice,
    });
    expect(t.analytics.accesses.at(-1)?.mode).toBe(mode);

    const next = await t.openNextPage();
    await expect.poll(() => next.analytics.accesses.at(-1)?.mode).toBe(mode);
    expect(saves).toHaveLength(1);
  },
);

test("a no holds on the next page when this one closed before it was saved", async () => {
  const t = await setupUsageDataAccount({ choice: "granted" });
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  void t.logic.setConsent("denied");
  await expect.poll(() => saves).toHaveLength(1);
  const next = await t.openNextPage();
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await expect.poll(t.storedChoice).toMatchObject({ consent: "denied" });
  expect(getModes(next.analytics)).toEqual(new Set(["off"]));
});

test("a tab follows the no of another tab once the account has it", async () => {
  const t = await setupUsageDataAccount({ choice: "granted" });
  await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("identified");
  const applied = t.analytics.accesses.length;
  const no = await noOf(t, { isUnsaved: true });
  answerInOtherTab(no);
  await new Promise((done) => setTimeout(done, 50));
  expect(t.analytics.accesses).toHaveLength(applied);
  answerInOtherTab({ ...no, isUnsaved: false });
  await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
  await readSettingsAgain(t);
  for (const access of t.analytics.accesses.slice(applied))
    expect(access.mode).toBe("off");
});

test.each([
  ["hears of it", true],
  ["slept meanwhile", false],
] as const)(
  "the no before a sign-out in another tab stays when this one %s",
  async (_tab, isTold) => {
    const t = await setupUsageDataAccount({ choice: "granted" });
    const no = await noOf(t, { isUnsaved: false, isSignedOut: true });
    const applied = t.analytics.accesses.length;
    answerInOtherTab(no, { isTold });
    if (isTold)
      await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
    await t.auth.signOut();
    await expect
      .poll(() => t.analytics.accesses.slice(applied).map(({ mode }) => mode))
      .toContain("paused");
    await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
    expect(JSON.parse(t.keptInBrowser())).toMatchObject({
      consent: "denied",
      account: null,
    });
    for (const { mode } of t.analytics.accesses.slice(applied))
      expect(["off", "paused"]).toContain(mode);
  },
);

test("a yes right after a visitor's no leaves the no when neither can be saved", async () => {
  const t = await setupUsageDataAccount({
    account: null,
    visitorAnswer: "denied",
  });
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  await t.signIn(t.first);
  await expect.poll(() => saves).toHaveLength(1);
  const isSaved = t.logic.setConsent("granted").then(
    () => true,
    () => false,
  );
  saves[0].fail();
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].fail();
  expect(await isSaved).toBe(false);
  expect(await t.logic.getStatus()).toMatchObject({ consent: "denied" });
  expect(JSON.parse(t.keptInBrowser())).toMatchObject({
    consent: "denied",
    isUnsaved: true,
  });
  expect(getModes(t.analytics)).toEqual(new Set(["off", "paused"]));
});

test("a no does not wait for what still loads, and ends what waits behind it", async () => {
  const t = await setupUsageDataAccount({ choice: "granted" });
  const loading = Promise.withResolvers<void>();
  t.analytics.answer = loading.promise;
  const user = await t.auth.getCachedCurrentUser();
  const settingsChange = {
    type: "settingsChanged",
    userId: user!.id,
    settings: user!.settings!,
  } as const;
  // The first still loads, and the second waits for it.
  await t.modules.settings.events.emit(settingsChange);
  await t.modules.settings.events.emit(settingsChange);
  await expect
    .poll(() => t.analytics.accesses.map(({ mode }) => mode))
    .toEqual(["identified", "identified"]);
  answerInOtherTab(await noOf(t, { isUnsaved: false }));
  expect(t.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  loading.resolve();
  await new Promise((done) => setTimeout(done, 50));
  expect(t.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(await t.logic.getStatus()).toMatchObject({ consent: "denied" });
});

/** A visitor said no and signed in, and the account could not save it. */
async function setupLostNo() {
  const t = await setupUsageDataAccount({
    account: null,
    visitorAnswer: "denied",
  });
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  await t.signIn(t.first);
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  await new Promise((done) => setTimeout(done, 50));
  return { ...t, saves };
}

test("a yes from another device replaces an older no that was never saved", async () => {
  const t = await setupLostNo();
  await t.storeConfig({
    consent: "granted",
    decidedAt: new Date(Date.now() + 1_000).toISOString(),
  });
  t.storage.user.clearUserCache();
  await t.modules.settings.refreshSettings();
  await expect
    .poll(() => t.logic.getStatus())
    .toMatchObject({ consent: "granted" });
  expect(t.analytics.accesses.at(-1)?.mode).toBe("identified");
});

test("a no that was never saved counts when its account comes back", async () => {
  const t = await setupLostNo();
  const user = await t.auth.getCachedCurrentUser();
  const type = "authStateChanged";
  await t.auth.events.emit({ type, user: null, hasAuthSession: false });
  await expect
    .poll(() => JSON.parse(t.keptInBrowser()))
    .toMatchObject({ consent: "denied", account: null });
  await t.auth.events.emit({ type, user, hasAuthSession: true });
  await expect.poll(() => t.saves).toHaveLength(2);
  t.saves[1].release();
  await expect.poll(t.storedChoice).toMatchObject({ consent: "denied" });
  expect(getModes(t.analytics)).not.toContain("anonymous");
});

test("a no that was never saved does not replace the yes of the next account", async () => {
  const t = await setupLostNo();
  await t.storeConfig({ consent: "granted", decidedAt: DECIDED }, t.second);
  await t.auth.signOut();
  await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("off");
  await t.signIn(t.second);
  await expect.poll(() => t.analytics.accesses.at(-1)?.mode).toBe("identified");
  expect(await t.storedChoice(t.second)).toMatchObject({ consent: "granted" });
  expect(t.saves).toHaveLength(1);
});

test("a no stays off on a page that reads the settings from before it", async () => {
  const t = await setupUsageDataAccount({ choice: "granted" });
  t.cloud.setMockResponse("get-current-user-settings", async () => {
    throw new Error("offline");
  });
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  const no = t.logic.setConsent("denied");
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].release();
  await no;
  expect(await t.storedChoice()).toMatchObject({ consent: "denied" });
  const user = await t.auth.getCachedCurrentUser();
  expect(user!.settings!.productAnalytics.config.consent).toBe("granted");
  const next = await t.openNextPage();
  expect(getModes(next.analytics)).toEqual(new Set(["off"]));
  expect(await next.logic.getStatus()).toMatchObject({ consent: "denied" });
  expect(JSON.parse(t.keptInBrowser())).toMatchObject({ isUnsaved: false });
  // The account has it already.
  expect(saves).toHaveLength(1);
});

test("a no that was never saved stays one when an older account uses the browser meanwhile", async () => {
  const createdAt = Date.now() - 60_000;
  const left = {
    consent: "denied",
    decidedAt: new Date().toISOString(),
    account: null,
    isUnsaved: true,
    leftBy: createdAt,
  } as const;
  const t = await setupUsageDataAccount({
    leftInBrowser: left,
    firstDaysEndInMs: -1,
  });
  expect(t.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(JSON.parse(t.keptInBrowser())).toEqual(left);
});
