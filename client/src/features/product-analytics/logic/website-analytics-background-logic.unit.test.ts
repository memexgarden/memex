// @vitest-environment happy-dom
import { LOCAL_LANDING_DEMO_OWNER_USER_ID } from "@app/common/features/demo-mode/types";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { expect, onTestFinished, test } from "vitest";
import { AuthStorage } from "@/features/auth/storage/auth-storage";
import type { MemexAuthUser } from "@/features/auth/types";
import { FakeProductAnalyticsService } from "../services/fake-product-analytics-service";
import { AnalyticsChoiceStorage } from "../storage/analytics-choice-storage";
import { CHOICE_KEY, comeBackWithBackButton } from "../storage/test-other-tab";
import { NO_ANALYTICS_CHOICE, type AnalyticsChoice } from "../utils/access";
import type { BeforeAnswer } from "./types";
import { WebsiteAnalyticsBackgroundLogic } from "./website-analytics-background-logic";

const SESSION_KEY = "session";
const NOW = Date.parse("2026-12-27T12:00:00Z");

type SessionUser = Partial<MemexAuthUser> | null;

/** A page of the website in a browser that knows this choice. */
async function openPage({
  beforeAnswer = "counted",
  mayAsk = true,
  isExplanation = false,
  isSignedIn = false,
  user = { id: "account" },
  choice = {},
  now = NOW,
}: {
  beforeAnswer?: BeforeAnswer;
  mayAsk?: boolean;
  isExplanation?: boolean;
  isSignedIn?: boolean;
  /** Of the stored session. Without one, nobody can read it. */
  user?: SessionUser;
  choice?: Partial<AnalyticsChoice>;
  now?: number;
} = {}) {
  localStorage.clear();
  const analytics = new FakeProductAnalyticsService();
  const choiceStorage = new AnalyticsChoiceStorage({ page: window });
  choiceStorage.write({ ...NO_ANALYTICS_CHOICE, ...choice });
  if (isSignedIn)
    localStorage.setItem(
      SESSION_KEY,
      user ? JSON.stringify({ user }) : "not readable",
    );
  const auth = new AuthStorage({ sessionStorage: null, localStorage });
  const logic = new WebsiteAnalyticsBackgroundLogic({
    beforeAnswer,
    mayAsk,
    isExplanation,
    readSession: () => auth.getStoredSession(SESSION_KEY),
    analytics,
    choiceStorage,
    logger: new MemoryLoggerService(),
    now: () => now,
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  return { logic, analytics, choiceStorage };
}

/** Of an account that allows it. */
const agreed = {
  consent: "granted",
  account: { analyticsId: "code", createdAt: NOW - 1 },
} as const;

test("an open website page follows the choice of another tab", async () => {
  const { analytics, choiceStorage } = await openPage();
  expect(analytics.accesses).toEqual([{ mode: "anonymous", endsAt: null }]);

  choiceStorage.write({ ...NO_ANALYTICS_CHOICE, consent: "denied" });
  window.dispatchEvent(new StorageEvent("storage", { key: "another-key" }));
  expect(analytics.accesses).toHaveLength(1);
  // A browser tells the other tabs of a change with this event.
  window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test.each([
  ["granted", "visitor"],
  ["denied", "off"],
] as const)(
  "%s on the website applies at once, and stays for the account",
  async (consent, mode) => {
    const { logic, analytics, choiceStorage } = await openPage();
    expect(logic.state.isOpen).toBe(true);
    logic.choose(consent);
    expect(logic.state).toMatchObject({ isOpen: false, consent });
    await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode });
    expect(choiceStorage.read()).toEqual({
      consent,
      decidedAt: new Date(NOW).toISOString(),
      account: null,
      isUnsaved: true,
    });
  },
);

test("asks only a visitor whose visit may not be connected yet", async () => {
  const isAsked = async (options: Parameters<typeof openPage>[0]) =>
    (await openPage(options)).logic.state.isOpen;
  expect(await isAsked({})).toBe(true);
  expect(await isAsked({ beforeAnswer: "connected" })).toBe(false);
  expect(await isAsked({ beforeAnswer: "nothing" })).toBe(false);
  expect(await isAsked({ mayAsk: false })).toBe(false);
  expect(await isAsked({ choice: { consent: "denied" } })).toBe(false);
  // A person with an account answers in the app.
  expect(await isAsked({ choice: { ...agreed }, isSignedIn: true })).toBe(
    false,
  );
  expect(await isAsked({ isSignedIn: true })).toBe(false);
});

test("counts nothing for a signed-in person whose answer the app did not leave here", async () => {
  for (const isExplanation of [false, true]) {
    const { logic, analytics } = await openPage({
      isExplanation,
      isSignedIn: true,
    });
    expect(analytics.accesses).toEqual([
      { mode: "paused", keepsVisitor: false },
    ]);
    expect(logic.state.isOpen).toBe(false);
  }
  const connected = await openPage({
    beforeAnswer: "connected",
    isSignedIn: true,
    choice: { account: agreed.account },
  });
  expect(connected.analytics.accesses).toMatchObject([
    { mode: "identified", analyticsId: "code", isRecorded: false },
  ]);
});

test("only the session of an account counts as signed in", async () => {
  const isVisitor = async (user: SessionUser) =>
    (await openPage({ isSignedIn: true, user })).logic.state.isOpen;
  // A guest of a shared link, and the visitor of the demo.
  expect(await isVisitor({ id: "guest", is_anonymous: true })).toBe(true);
  expect(await isVisitor({ id: LOCAL_LANDING_DEMO_OWNER_USER_ID })).toBe(true);
  expect(await isVisitor({ id: "account" })).toBe(false);
  // It can still be one of an account.
  expect(await isVisitor(null)).toBe(false);
});

test("where the law allows it, the visit of a new account waits for the app", async () => {
  const { analytics } = await openPage({
    beforeAnswer: "connected",
    isSignedIn: true,
  });
  expect(analytics.accesses).toEqual([{ mode: "paused", keepsVisitor: true }]);
});

test("uses no code or yes of an account that signed out before the app noticed", async () => {
  const { analytics, choiceStorage, logic } = await openPage({
    choice: { ...agreed, decidedAt: "2026-12-26T12:00:00.000Z" },
  });
  expect(analytics.accesses).toEqual([{ mode: "anonymous", endsAt: null }]);
  expect(choiceStorage.read()).toEqual(NO_ANALYTICS_CHOICE);
  expect(logic.state.isOpen).toBe(true);
  // A no stays for whoever comes next.
  const refused = await openPage({
    choice: { ...agreed, consent: "denied" },
  });
  expect(refused.analytics.accesses).toEqual([{ mode: "off" }]);
  expect(refused.choiceStorage.read()).toMatchObject({
    consent: "denied",
    account: null,
  });
});

test("removes the code of an account that is not measured now", async () => {
  const { account } = agreed;
  const later = await openPage({
    now: NOW + 14 * 24 * 60 * 60 * 1000,
    isSignedIn: true,
    choice: { ...agreed },
  });
  expect(later.analytics.accesses).toEqual([{ mode: "off" }]);
  expect(later.choiceStorage.read()).toMatchObject({
    consent: "granted",
    account: { ...account, analyticsId: null },
  });
  // On a journey to Europe, where the account must answer first.
  const { choiceStorage } = await openPage({
    isSignedIn: true,
    choice: { account },
  });
  expect(choiceStorage.read()).toEqual(NO_ANALYTICS_CHOICE);
});

test("an answer is later than the one it replaces", async () => {
  const ahead = new Date(NOW + 60_000).toISOString();
  const { logic, choiceStorage } = await openPage({
    isExplanation: true,
    choice: { consent: "granted", decidedAt: ahead },
  });
  logic.choose("denied");
  const { consent, decidedAt } = choiceStorage.read();
  expect(consent).toBe("denied");
  expect(decidedAt! > ahead).toBe(true);
});

test("a website page that comes back with the Back button follows a no it missed", async () => {
  const { analytics, choiceStorage } = await openPage();
  choiceStorage.write({ ...NO_ANALYTICS_CHOICE, consent: "denied" });
  comeBackWithBackButton({ persisted: false });
  expect(analytics.accesses).toHaveLength(1);
  comeBackWithBackButton();
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("the page that explains it always offers a visitor the choice", async () => {
  const isExplanation = true;
  const { logic, analytics } = await openPage({
    isExplanation,
    beforeAnswer: "connected",
    mayAsk: false,
  });
  expect(logic.state.isOpen).toBe(true);
  logic.choose("denied");
  expect(logic.state).toMatchObject({ isOpen: true, consent: "denied" });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  logic.choose("granted");
  await expect
    .poll(() => analytics.accesses.at(-1))
    .toEqual({ mode: "visitor" });

  for (const options of [
    { beforeAnswer: "nothing" as const },
    { choice: { ...agreed }, isSignedIn: true },
  ])
    expect(
      (await openPage({ isExplanation, ...options })).logic.state.isOpen,
    ).toBe(false);
});
