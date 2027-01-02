import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { setupUsageDataAccount } from "@/features/core/tests/test-usage-data-account";
import type { ProductAnalyticsBackgroundRemoteInterface } from "@/features/product-analytics/logic/types";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { UsageDataChoiceLogic } from "./usage-data-choice-logic";
import { UsageDataGlobalPlugin } from "./usage-data-global-plugin";

/** The question and the settings on one page, for a new account. */
async function setup(options?: { firstDaysEndInMs: number }) {
  const account = await setupUsageDataAccount(options);
  const usageData = new UsageDataGlobalPlugin({ client: account.logic });
  await usageData.initialize();
  const open = async () => {
    const { logic } = await setupLogicTest(
      {},
      () =>
        new UsageDataChoiceLogic({
          usageData: usageData.reader,
          waitsForIdle: false,
        }),
    );
    return logic;
  };
  onTestFinished(() => usageData.cleanup());
  const question = await open();
  await expect.poll(() => usageData.state.status?.shouldAsk).toBe(true);
  return { ...account, usageData, question, open };
}

/** Calls the Logic through a transport whose answers wait for the test. */
function connectSlowly(
  logic: Awaited<ReturnType<typeof setupUsageDataAccount>>["logic"],
) {
  const answers: { result: Promise<unknown>; arrive: () => void }[] = [];
  const transport = new DirectRpcTransport();
  const { call } = transport;
  transport.call = (...args) => {
    const result = call(...args);
    const arrival = Promise.withResolvers<void>();
    answers.push({ result, arrive: arrival.resolve });
    return Object.assign(
      arrival.promise.then(() => result),
      { [Symbol.asyncIterator]: () => result[Symbol.asyncIterator]() },
    );
  };
  onTestFinished(createRpcServer(transport, { productAnalytics: logic }));
  const { productAnalytics: client } = createRpcClient<{
    productAnalytics: ProductAnalyticsBackgroundRemoteInterface;
  }>(transport);
  return { client, answers };
}

test("the question goes away at once, also in the settings, and the choice is stored", async () => {
  const { usageData, question, open, holdRequests, storedChoice } =
    await setup();
  await open();
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const chosen = question.choose("denied");
  expect(usageData.state.status).toMatchObject({
    consent: "denied",
    shouldAsk: false,
  });
  await expect.poll(() => saves).toHaveLength(1);
  saves[0].release();
  await chosen;
  expect(await storedChoice()).toMatchObject({ consent: "denied" });
  expect(usageData.state.status?.consent).toBe("denied");
});

test.each(["granted", "denied"] as const)(
  "the question comes back with a message when %s is not stored",
  async (consent) => {
    const { usageData, question, open, holdRequests } = await setup();
    const settings = await open();
    const saves = holdRequests("PATCH", ["user_profiles"]);
    const chosen = question.choose(consent);
    await expect.poll(() => saves).toHaveLength(1);
    saves[0].fail();
    await chosen;
    expect(usageData.state.status).toMatchObject({
      consent: null,
      shouldAsk: true,
    });
    expect(question.state.chooseError).toBeTruthy();
    expect(settings.state.chooseError).toBeNull();
  },
);

test("follows a choice made on another device", async () => {
  const { usageData, storeConfig, storage, modules } = await setup();
  await storeConfig({
    consent: "granted",
    decidedAt: new Date().toISOString(),
  });
  storage.user.clearUserCache();
  await modules.settings.refreshSettings();
  await expect
    .poll(() => usageData.state.status)
    .toMatchObject({ consent: "granted", shouldAsk: false });
});

test("follows the choice again after the page was hidden", async () => {
  const { usageData, logic, open } = await setup();
  await usageData.cleanup();
  await logic.setConsent("denied");
  expect(usageData.state.status?.consent).toBeNull();
  await usageData.initialize();
  await open();
  await expect.poll(() => usageData.state.status?.consent).toBe("denied");
  await logic.setConsent("granted");
  await expect.poll(() => usageData.state.status?.consent).toBe("granted");
});

test("a save that fails late does not bring back the question of the account before", async () => {
  const { usageData, question, holdRequests, signIn, second, storeConfig } =
    await setup();
  await storeConfig(
    { consent: "granted", decidedAt: new Date().toISOString() },
    second,
  );
  const saves = holdRequests("PATCH", ["user_profiles"]);
  const chosen = question.choose("denied");
  await expect.poll(() => saves).toHaveLength(1);
  await signIn(second);
  await expect
    .poll(() => usageData.state.status)
    .toMatchObject({ consent: "granted", shouldAsk: false });
  saves[0].fail();
  await chosen;
  expect(usageData.state.status).toMatchObject({
    consent: "granted",
    shouldAsk: false,
  });
});

test("the question is over when the first 14 days end on an open page", async () => {
  const { usageData } = await setup({ firstDaysEndInMs: 2_000 });
  expect(usageData.state.status?.shouldAsk).toBe(true);
  await expect
    .poll(() => usageData.state.status?.shouldAsk, { timeout: 5_000 })
    .toBe(false);
});

test("a new account on the page starts without the status of the one before", async () => {
  const { usageData } = await setup();
  usageData.reset();
  expect(usageData.state.status).toBeNull();
  await expect.poll(() => usageData.state.status?.shouldAsk).toBe(true);
});

test("a status that was read for the account before does not win", async () => {
  const { logic, signIn, second, storeConfig } = await setupUsageDataAccount();
  await storeConfig(
    { consent: "denied", decidedAt: new Date().toISOString() },
    second,
  );
  const { client, answers } = connectSlowly(logic);
  const usageData = new UsageDataGlobalPlugin({ client });
  await usageData.initialize();
  onTestFinished(() => usageData.cleanup());
  const before = Effect.runPromise(usageData.reader.ensureStatus());
  await expect.poll(() => answers).toHaveLength(1);
  await signIn(second);
  await expect
    .poll(() => logic.getStatus())
    .toMatchObject({ consent: "denied" });
  usageData.reset();
  await expect.poll(() => answers).toHaveLength(2);
  expect(await answers[0].result).toMatchObject({
    consent: null,
    shouldAsk: true,
  });
  answers[0].arrive();
  await before;
  expect(usageData.state.status).toBeNull();
  answers[1].arrive();
  await expect
    .poll(() => usageData.state.status)
    .toMatchObject({ consent: "denied", shouldAsk: false });
});
