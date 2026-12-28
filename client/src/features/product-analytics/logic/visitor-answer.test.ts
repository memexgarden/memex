import { expect, test } from "vitest";
import {
  answerInOtherTab,
  comeBackWithBackButton,
} from "../storage/test-other-tab";
import {
  codeOf,
  DECIDED,
  setupUsageDataAccount,
} from "@/features/core/tests/test-usage-data-account";

const answerOfVisitor = (consent: "granted" | "denied") => ({
  consent,
  decidedAt: new Date().toISOString(),
  account: null,
  isUnsaved: true,
});

test("where the law allows it, a visit belongs to the account before an answer", async () => {
  const { auth, logic, analytics, signIn, expectAccount, first, storedChoice } =
    await setupUsageDataAccount({ account: null, beforeAnswer: "connected" });
  await expect.poll(() => analytics.accesses).toEqual([{ mode: "visitor" }]);
  await signIn(first);
  await expectAccount(first.user.id);
  const connected = {
    mode: "identified",
    analyticsId: await codeOf(first.user.id),
    isRecorded: false,
  };
  await expect.poll(() => analytics.accesses.at(-1)).toMatchObject(connected);
  // The visit stays while the account loads.
  expect(analytics.accesses).toContainEqual({
    mode: "paused",
    keepsVisitor: true,
  });
  expect(await logic.getStatus()).toMatchObject({ shouldAsk: true });
  expect(await storedChoice()).toBeNull();
  await logic.setConsent("denied");
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });

  // The next person at this browser is not the one before.
  await logic.setConsent("granted");
  await auth.signOut();
  await expect
    .poll(() => analytics.accesses.slice(-2))
    .toEqual([{ mode: "paused", keepsVisitor: false }, { mode: "visitor" }]);
});

test.each(["granted", "denied"] as const)(
  "%s on the website counts for the account, which is not asked again",
  async (visitorAnswer) => {
    const { logic, analytics, storedChoice } = await setupUsageDataAccount({
      visitorAnswer,
    });
    await expect.poll(storedChoice).toMatchObject({ consent: visitorAnswer });
    await expect
      .poll(() => analytics.accesses.at(-1)?.mode)
      .toBe(visitorAnswer === "granted" ? "identified" : "off");
    expect(await logic.getStatus()).toMatchObject({
      consent: visitorAnswer,
      shouldAsk: false,
    });
  },
);

test("a visitor's yes does not replace the no of the account", async () => {
  const refused = await setupUsageDataAccount({
    choice: "denied",
    visitorAnswer: "granted",
  });
  expect(refused.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(await refused.storedChoice()).toMatchObject({ consent: "denied" });
});

test("a visitor's yes does not replace a no that the page does not know yet", async () => {
  const t = await setupUsageDataAccount({
    account: null,
    visitorAnswer: "granted",
  });
  const saves = t.holdRequests("PATCH", ["user_profiles"]);
  await t.signIn(t.first);
  await expect.poll(() => saves).toHaveLength(1);
  // Another device said no before the visitor's yes.
  await t.storeConfig({ consent: "denied", decidedAt: DECIDED });
  saves[0].release();
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await expect
    .poll(() => t.logic.getStatus())
    .toMatchObject({ consent: "denied" });
  expect(await t.storedChoice()).toMatchObject({ consent: "denied" });
  expect(t.analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(t.analytics.accesses.map(({ mode }) => mode)).not.toContain(
    "identified",
  );
});

test("a visitor's later no replaces the yes of the account", async () => {
  const { analytics, storedChoice } = await setupUsageDataAccount({
    choice: "granted",
    visitorAnswer: "denied",
  });
  await expect.poll(storedChoice).toMatchObject({ consent: "denied" });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a new account is asked when the answer of the visitor cannot be saved", async () => {
  const { logic, analytics, holdRequests, signIn, first, storedChoice } =
    await setupUsageDataAccount({ account: null, visitorAnswer: "granted" });
  const saves = holdRequests("PATCH", ["user_profiles"]);
  await signIn(first);
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  await expect
    .poll(() => logic.getStatus())
    .toMatchObject({ consent: null, shouldAsk: true });
  expect(await storedChoice()).toBeNull();
  expect(analytics.accesses.at(-1)?.mode).toBe("anonymous");
});

test("the no of a visitor stays with the browser when an older account signs in", async () => {
  const { auth, analytics, storedChoice } = await setupUsageDataAccount({
    visitorAnswer: "denied",
    firstDaysEndInMs: -1,
  });
  expect(await storedChoice()).toBeNull();
  await auth.signOut();
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("off");
  await new Promise((done) => setTimeout(done, 50));
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain("anonymous");
});

test.each(["granted", null] as const)(
  "a no on the website counts for the account that is signed in here and said %s",
  async (choice) => {
    const { logic, analytics, storedChoice } = await setupUsageDataAccount({
      choice: choice ?? undefined,
    });
    await expect
      .poll(() => analytics.accesses.at(-1)?.mode)
      .toBe(choice ? "identified" : "anonymous");
    // The page of the website was open since before the sign-in.
    answerInOtherTab(answerOfVisitor("denied"));
    await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
    await expect.poll(storedChoice).toMatchObject({ consent: "denied" });
    expect(await logic.getStatus()).toMatchObject({
      consent: "denied",
      shouldAsk: false,
    });
  },
);

test.each(["account", "visitor"] as const)(
  "a yes of the %s is gone after the sign-out",
  async (from) => {
    const { auth, analytics, storedChoice, keptInBrowser, signIn, second } =
      await setupUsageDataAccount(
        from === "account"
          ? { choice: "granted" }
          : { visitorAnswer: "granted" },
      );
    await expect.poll(storedChoice).toMatchObject({ consent: "granted" });
    await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("identified");
    await auth.signOut();
    await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
    expect(keptInBrowser()).toBe("");
    await signIn(second);
    await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
    expect(await storedChoice(second)).toBeNull();
  },
);

test("a yes on the website that the account could not save is gone after the sign-out", async () => {
  const { auth, analytics, holdRequests, signIn, first, keptInBrowser } =
    await setupUsageDataAccount({ account: null, visitorAnswer: "granted" });
  const saves = holdRequests("PATCH", ["user_profiles"]);
  await signIn(first);
  await expect.poll(() => saves).toHaveLength(1);
  await auth.signOut();
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
  expect(keptInBrowser()).toBe("");
  saves[0].fail();
});

test("an account is asked, whatever yes another account left in this browser", async () => {
  const { logic, analytics, storedChoice } = await setupUsageDataAccount({
    leftInBrowser: {
      consent: "granted",
      decidedAt: DECIDED,
      account: { createdAt: 1, analyticsId: "of somebody else" },
      isUnsaved: true,
    },
  });
  await expect
    .poll(() => logic.getStatus())
    .toMatchObject({ consent: null, shouldAsk: true });
  expect(await storedChoice()).toBeNull();
  expect(new Set(analytics.accesses.map(({ mode }) => mode))).toEqual(
    new Set(["anonymous"]),
  );
});

test("the no of an account counts for the next one that gave no answer", async () => {
  const { auth, logic, analytics, signIn, second, storedChoice } =
    await setupUsageDataAccount({ choice: "denied" });
  await auth.signOut();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  await signIn(second);
  await expect
    .poll(() => storedChoice(second))
    .toMatchObject({ consent: "denied" });
  expect(await logic.getStatus()).toMatchObject({ shouldAsk: false });
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain("anonymous");
});

test("the no of an account does not replace the yes of the next one", async () => {
  const { auth, analytics, signIn, second, storeConfig, storedChoice } =
    await setupUsageDataAccount({ choice: "denied" });
  await storeConfig(
    { consent: "granted", decidedAt: "2026-11-01T12:00:00.000Z" },
    second,
  );
  await auth.signOut();
  await signIn(second);
  await expect
    .poll(() => analytics.accesses.at(-1))
    .toMatchObject({
      mode: "identified",
      analyticsId: await codeOf(second.user.id),
    });
  expect(await storedChoice(second)).toMatchObject({ consent: "granted" });
});

test("a yes that cannot be saved leaves the visitor's no that is not saved either", async () => {
  const { logic, analytics, holdRequests, signIn, first, keptInBrowser } =
    await setupUsageDataAccount({ account: null, visitorAnswer: "denied" });
  const saves = holdRequests("PATCH", ["user_profiles"]);
  await signIn(first);
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  await expect
    .poll(() => JSON.parse(keptInBrowser()))
    .toMatchObject({ consent: "denied", isUnsaved: true });
  await new Promise((done) => setTimeout(done, 50));
  const isSaved = logic.setConsent("granted").then(
    () => true,
    () => false,
  );
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].fail();
  expect(await isSaved).toBe(false);
  expect(await logic.getStatus()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(JSON.parse(keptInBrowser())).toMatchObject({
    consent: "denied",
    isUnsaved: true,
  });
});

test.each([
  ["granted", "a page that hears of it", true, "identified"],
  ["denied", "a page that hears of it", true, "off"],
  ["granted", "a page that slept meanwhile", false, "identified"],
  ["denied", "a page that slept meanwhile", false, "off"],
] as const)(
  "%s on the website in another tab counts for the account that signs in on %s",
  async (consent, _page, isTold, mode) => {
    const { analytics, signIn, first, storedChoice } =
      await setupUsageDataAccount({ account: null });
    await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
    const answer = answerOfVisitor(consent);
    answerInOtherTab(answer, { isTold });
    if (isTold)
      await expect
        .poll(() => analytics.accesses.at(-1)?.mode)
        .toBe(consent === "granted" ? "visitor" : "off");
    const applied = analytics.accesses.length;
    await signIn(first);
    // With the time of the visitor's answer, so that a later one elsewhere counts.
    await expect
      .poll(storedChoice)
      .toMatchObject({ consent, decidedAt: answer.decidedAt });
    await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe(mode);
    if (consent === "denied")
      expect(
        new Set(analytics.accesses.slice(applied).map((access) => access.mode)),
      ).toEqual(new Set(["paused", "off"]));
  },
);

test("a page that comes back with the Back button follows the answer it missed", async () => {
  const { analytics } = await setupUsageDataAccount({ account: null });
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
  answerInOtherTab(answerOfVisitor("denied"), { isTold: false });
  comeBackWithBackButton();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a visitor's no that cannot be saved still holds, and is saved later", async () => {
  const {
    auth,
    logic,
    analytics,
    holdRequests,
    signIn,
    first,
    storedChoice,
    keptInBrowser,
  } = await setupUsageDataAccount({ account: null, visitorAnswer: "denied" });
  const saves = holdRequests("PATCH", ["user_profiles"]);
  await signIn(first);
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].fail();
  await expect.poll(() => analytics.accesses.length).toBeGreaterThan(1);
  await new Promise((done) => setTimeout(done, 50));
  expect(await storedChoice()).toBeNull();
  expect(await logic.getStatus()).toMatchObject({
    consent: "denied",
    shouldAsk: false,
  });
  // The next page finds it here, and so does the next sign-in.
  expect(JSON.parse(keptInBrowser())).toMatchObject({
    consent: "denied",
    isUnsaved: true,
  });
  await auth.events.emit({
    type: "authStateChanged",
    user: await auth.getCachedCurrentUser(),
    hasAuthSession: true,
  });
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await expect.poll(storedChoice).toMatchObject({ consent: "denied" });
  await expect
    .poll(() => JSON.parse(keptInBrowser()))
    .toMatchObject({ consent: "denied", isUnsaved: false });
  expect(new Set(analytics.accesses.map(({ mode }) => mode))).toEqual(
    new Set(["off", "paused"]),
  );
});

test("the visit and the yes of a visitor end with a sign-out, also when the account never loaded", async () => {
  const { auth, analytics, keptInBrowser } = await setupUsageDataAccount({
    account: null,
    visitorAnswer: "granted",
  });
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("visitor");
  const session = { type: "authStateChanged", user: null } as const;
  await auth.events.emit({ ...session, hasAuthSession: true });
  expect(analytics.accesses.at(-1)).toEqual({
    mode: "paused",
    keepsVisitor: true,
  });
  await auth.events.emit({ ...session, hasAuthSession: false });
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("anonymous");
  expect(analytics.accesses).toContainEqual({
    mode: "paused",
    keepsVisitor: false,
  });
  expect(keptInBrowser()).toBe("");
});

test("a sign-in that does not work keeps the answer of the visitor", async () => {
  const { auth, analytics } = await setupUsageDataAccount({
    account: null,
    visitorAnswer: "granted",
  });
  await auth.events.emit({
    type: "authStateChanged",
    user: null,
    hasAuthSession: false,
  });
  await expect.poll(() => analytics.accesses.at(-1)?.mode).toBe("visitor");
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain("paused");
});
