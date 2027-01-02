import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { createSelfHostedAnalyticsId } from "@app/common/features/product-analytics/utils/analytics-id";
import { Deferred, Effect } from "effect";
import { expect, test } from "vitest";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { DeleteUsageDataLogic } from "./delete-usage-data-logic";

const cryptoService = new CryptoService(globalThis.crypto);
const keyOf = (index: number) => index.toString(16).padStart(64, "0");
const codeOf = (index: number) =>
  runBoundaryEffect(createSelfHostedAnalyticsId(cryptoService, keyOf(index)));

function setup({
  error,
  waitForOthers = Effect.sleep(10),
}: { error?: Error; waitForOthers?: Effect.Effect<void> } = {}) {
  const requests: string[][] = [];
  const logic = new DeleteUsageDataLogic({
    usageData: {
      deleteUsageData: (codes) =>
        Effect.suspend(() => {
          requests.push(codes);
          return error ? Effect.fail(error) : Effect.void;
        }),
    },
    crypto: cryptoService,
    waitForOthers,
  });
  return {
    requests,
    remove: (payload: unknown) => runBoundaryEffect(logic.execute(payload)),
  };
}

test("deletes the data of the account whose key it gets", async () => {
  const { requests, remove } = setup();
  expect(await remove({ deletionKey: keyOf(1) })).toEqual({ ok: true });
  expect(requests).toEqual([[await codeOf(1)]]);
});

test("refuses the code of an account and anything that is no key", async () => {
  const { requests, remove } = setup();
  for (const payload of [
    { analyticsId: await codeOf(1) },
    { deletionKey: await codeOf(1) },
    { deletionKey: `${keyOf(1)}0` },
    { deletionKey: [keyOf(1)] },
    keyOf(1),
    {},
    null,
  ])
    await expect(remove(payload)).rejects.toMatchObject({ httpStatus: 400 });
  expect(requests).toEqual([]);
});

test("many calls at once share one request, so made-up keys do not block real ones", async () => {
  const full = Deferred.makeUnsafe<void>();
  const { requests, remove } = setup({ waitForOthers: Deferred.await(full) });
  const refused: unknown[] = [];
  const calls = Array.from({ length: 1_001 }, (_, index) =>
    remove({ deletionKey: keyOf(index) }).catch(({ httpStatus }) =>
      refused.push(httpStatus),
    ),
  );
  // A request that is full refuses the next call at once.
  await expect.poll(() => refused).toEqual([429]);
  await runBoundaryEffect(Deferred.succeed(full, undefined));
  await Promise.all(calls);
  expect(refused).toEqual([429]);
  expect(requests.map((codes) => codes.length)).toEqual([1_000]);

  await remove({ deletionKey: keyOf(1) });
  expect(requests).toHaveLength(2);
});

test("every call of a request that fails gets the failure", async () => {
  const { remove } = setup({ error: new Error("offline") });
  const answers = await Promise.allSettled([
    remove({ deletionKey: keyOf(1) }),
    remove({ deletionKey: keyOf(2) }),
  ]);
  expect(answers.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
});
