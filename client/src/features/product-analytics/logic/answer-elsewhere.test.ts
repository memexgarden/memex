import { CryptoService } from "@app/common/features/core/services/crypto-service";
import {
  createDeletionKey,
  createSelfHostedAnalyticsId,
} from "@app/common/features/product-analytics/utils/analytics-id";
import { Effect } from "effect";
import { expect, test } from "vitest";
import {
  DECIDED,
  setupUsageDataAccount,
} from "@/features/core/tests/test-usage-data-account";
import { answerInOtherTab } from "../storage/test-other-tab";
import type { ProductAnalyticsStatus } from "./types";

const webCrypto = new CryptoService(globalThis.crypto);

test("a no in another tab stops this one at once", async () => {
  const { analytics, keptInBrowser } = await setupUsageDataAccount({
    choice: "granted",
  });
  const inOtherTab = JSON.parse(keptInBrowser());
  // The answer of another account says nothing about this one.
  answerInOtherTab({
    ...inOtherTab,
    consent: "denied",
    account: { createdAt: 1 },
  });
  await new Promise((done) => setTimeout(done, 50));
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
  answerInOtherTab({ ...inOtherTab, consent: "denied" });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
});

test("a no in another tab holds against a yes that is still being saved here", async () => {
  const { auth, logic, analytics, holdRequests, storeConfig, storedChoice } =
    await setupUsageDataAccount();
  const user = await auth.getCachedCurrentUser();
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const yes = logic.setConsent("granted");
  await expect.poll(() => saves).toHaveLength(1);
  const no = {
    consent: "denied",
    decidedAt: new Date(Date.now() + 1_000).toISOString(),
  } as const;
  answerInOtherTab({ ...no, account: { createdAt: user!.created_at } });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  // The other tab saved its no while the yes was on its way.
  await storeConfig(no);
  saves[0].release();
  // The account changed since the yes read it, so it is read again. The later
  // no stays.
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await yes;
  expect(await storedChoice()).toMatchObject(no);
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain(
    "identified",
  );
  expect(analytics.events).toEqual([]);
});

test("a yes in another tab of a self-hosted server counts here with the key of the account", async () => {
  const { auth, logic, analytics, storeConfig } = await setupUsageDataAccount({
    server: "self-hosted",
  });
  const user = await auth.getCachedCurrentUser();
  const deletionKey = createDeletionKey(webCrypto);
  const yes = {
    consent: "granted",
    decidedAt: new Date().toISOString(),
  } as const;
  await storeConfig({ ...yes, deletionKey });
  // What another account left here gives no code to this one.
  answerInOtherTab({
    ...yes,
    account: { createdAt: user!.created_at, analyticsId: "of somebody else" },
  });
  await expect
    .poll(() => analytics.accesses.at(-1))
    .toMatchObject({
      mode: "identified",
      analyticsId: await Effect.runPromise(
        createSelfHostedAnalyticsId(webCrypto, deletionKey),
      ),
    });
  expect(await logic.getStatus()).toMatchObject({ consent: "granted" });
});

test("the setting shows a later no of another device after a yes was saved here", async () => {
  const { logic, analytics, holdRequests, storeConfig, storedChoice } =
    await setupUsageDataAccount();
  const shown: ProductAnalyticsStatus[] = [];
  logic.events.listen((event) => {
    shown.push(event.status);
  });
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const yes = logic.setConsent("granted");
  await expect.poll(() => saves).toHaveLength(1);
  await storeConfig({
    consent: "denied",
    decidedAt: new Date(Date.now() + 1_000).toISOString(),
  });
  saves[0].release();
  // The account changed since the yes read it, so it is read again. The later
  // no stays.
  await expect.poll(() => saves).toHaveLength(2);
  saves[1].release();
  await yes;
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(analytics.accesses.at(-1)).toEqual({ mode: "off" });
  await expect.poll(() => shown.at(-1)).toMatchObject({ consent: "denied" });
});

test("an account of a self-hosted server without its key sends nothing, also not under a code that was here before", async () => {
  const { analytics } = await setupUsageDataAccount({
    server: "self-hosted",
    choice: "granted",
    leftInBrowser: {
      consent: "granted",
      decidedAt: DECIDED,
      account: { createdAt: 1, analyticsId: "of somebody else" },
      isUnsaved: false,
    },
  });
  await expect.poll(() => analytics.accesses.at(-1)).toEqual({ mode: "off" });
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain(
    "identified",
  );
});

test("an older no that another tab still reads does not undo a yes", async () => {
  const { auth, logic, analytics } = await setupUsageDataAccount();
  const user = await auth.getCachedCurrentUser();
  await logic.setConsent("granted");
  answerInOtherTab({
    consent: "denied",
    decidedAt: DECIDED,
    account: { createdAt: user!.created_at },
  });
  await new Promise((done) => setTimeout(done, 50));
  expect(analytics.accesses.map(({ mode }) => mode)).not.toContain("off");
  expect(await logic.getStatus()).toMatchObject({ consent: "granted" });
});

test("a new answer is later than one from a device whose clock is ahead", async () => {
  const ahead = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const { logic, analytics, storedChoice, keptInBrowser } =
    await setupUsageDataAccount({ choice: "granted", decidedAt: ahead });
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
  await logic.setConsent("denied");
  // Another tab compares the times, so that it does not follow an old answer.
  const no = JSON.parse(keptInBrowser());
  expect(no).toMatchObject({ consent: "denied" });
  expect(no.decidedAt > ahead).toBe(true);
  expect(await storedChoice()).toMatchObject({
    consent: "denied",
    decidedAt: no.decidedAt,
  });
  await logic.setConsent("granted");
  expect(await storedChoice()).toMatchObject({ consent: "granted" });
  expect(analytics.accesses.at(-1)?.mode).toBe("identified");
});
