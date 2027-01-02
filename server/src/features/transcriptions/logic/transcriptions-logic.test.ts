import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { getTranscriptionUsageMicrosForDurationSeconds } from "@app/common/features/core/utils/billing/transcription-billing";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { describeRequest } from "../../core/tests/stop-point";
import { PostgresWorkOwnershipService } from "../../core/services/postgres-work-ownership-service";
import { createTestBackendServices } from "../../core/tests/test-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { loadTweetVideoTranscriptFixture } from "../../twitter/testing/fixtures";

const recorded = loadTweetVideoTranscriptFixture();
const CREDITS = 10_000_000;
const DURATION = 395;

type Loss = {
  rpc: "memex_reserve_usage" | "memex_store_reserved_transcription";
  times: number;
  /** The database did the work, and only its answer is lost. */
  answerOnly?: boolean;
};

/** The real Logic, Storage, locks and charge. Only the provider is a double. */
async function setUp(
  transcribeAudioFile: () => Promise<never>,
  {
    credits = CREDITS,
    loss,
    workOwnership,
  }: {
    credits?: number;
    loss?: Loss;
    workOwnership?: PostgresWorkOwnershipService;
  } = {},
) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  process.env.MEMEX_DIRECT_DATABASE_URL = backend.stack.databaseUrl;
  const user = await backend.createUser();
  const granted = await backend.serviceClient.rpc(
    "memex_patch_user_entitlements",
    {
      p_user_id: user.id,
      p_set_usage_balance_payg_micros: credits,
      p_set_usage_balance_subscription_micros: 0,
    },
  );
  expect(granted.error).toBeNull();
  let toLose = loss?.times ?? 0;
  const { transcriptionsWorkflow } = setupDatabaseDeps({
    services: {
      ...createTestBackendServices({
        overrides: { assemblyAI: { transcribeAudioFile } },
      }),
      logger: new MemoryLoggerService(),
      ...(workOwnership && { workOwnership }),
    },
    fetch: async (input, init) => {
      const request = describeRequest(input, init);
      if (loss && toLose > 0 && request.includes(`/${loss.rpc}`)) {
        toLose -= 1;
        if (loss.answerOnly) await (await fetch(input, init)).text();
        throw new TypeError("fetch failed");
      }
      return fetch(input, init);
    },
  });
  const identifier = `transcription-${randomUUID()}`;
  const query = <Row extends object>(sql: string) =>
    backend.db.query<Row>(sql, [user.id]).then(({ rows }) => rows);
  return {
    async spend(usageMicros: number) {
      const { data, error } = await backend.serviceClient.rpc(
        "memex_consume_user_usage_balance",
        {
          p_user_id: user.id,
          p_usage_micros: usageMicros,
          p_updated_at_ms: Date.now(),
        },
      );
      expect(error).toBeNull();
      return data![0]!.reason;
    },
    holds: () =>
      query<{ amount: number }>(
        `select amount_micros as amount from private.usage_reservations
          where user_id = $1`,
      ),
    /** What a server leaves behind when it stops during a transcription. */
    stopServerWithHold: () =>
      query(
        `insert into private.usage_reservations(id, user_id, amount_micros)
           values (gen_random_uuid(), $1, ${price})`,
      ),
    async setBalance(balance: { payg: number; subscription: number }) {
      const { error } = await backend.serviceClient.rpc(
        "memex_patch_user_entitlements",
        {
          p_user_id: user.id,
          p_set_usage_balance_payg_micros: balance.payg,
          p_set_usage_balance_subscription_micros: balance.subscription,
        },
      );
      expect(error).toBeNull();
    },
    balance: () =>
      query<{ payg: number; subscription: number }>(
        `select (entitlements->>'usageBalancePaygMicros')::float8 as payg,
                (entitlements->>'usageBalanceSubscriptionMicros')::float8 as subscription
           from public.user_profiles where id = $1`,
      ).then(([row]) => row),
    /** Keeps the profile locked until the returned function runs. */
    async lockProfile() {
      const session = await backend.db.connect();
      onTestFinished(() => session.release(true));
      await session.query("begin");
      await session.query(
        "select 1 from public.user_profiles where id = $1 for update",
        [user.id],
      );
      return () => session.query("commit");
    },
    waitUntilBlocked: (rpc: string) =>
      expect
        .poll(() =>
          backend.db
            .query(
              `select 1 from pg_stat_activity
                where wait_event_type = 'Lock' and query like '%' || $1 || '%'`,
              [rpc],
            )
            .then(({ rows }) => rows.length),
        )
        .toBe(1),
    /** The steps of a server one by one, with its lock on a session of its own. */
    async holdPrice() {
      const id = randomUUID();
      const session = await backend.db.connect();
      onTestFinished(() => session.release(true));
      const lock = (sql: string) =>
        session.query(`select ${sql}(hashtextextended($1, 0))`, [
          `usage-reservation:${id}`,
        ]);
      const { serviceClient } = backend;
      await lock("pg_advisory_lock_shared");
      const reserve = async () => {
        const reserved = await serviceClient.rpc("memex_reserve_usage", {
          p_reservation_id: id,
          p_user_id: user.id,
          p_usage_micros: price,
        });
        expect(reserved).toMatchObject({ error: null, data: "ok" });
      };
      await reserve();
      return {
        reserve,
        loseLock: () => lock("pg_advisory_unlock_shared"),
        takeLockBack: () => lock("pg_advisory_lock_shared"),
        async release() {
          const { error } = await serviceClient.rpc(
            "memex_release_usage_reservation",
            { p_reservation_id: id },
          );
          expect(error).toBeNull();
        },
        async store() {
          const { data, error } = await serviceClient.rpc(
            "memex_store_reserved_transcription",
            {
              p_reservation_id: id,
              p_identifiers: [identifier],
              p_data: { transcriptText: text },
              p_user_id: user.id,
              p_usage_micros: price,
              p_price_version: "v1",
              p_updated_at_ms: Date.now(),
            },
          );
          expect(error).toBeNull();
          return data;
        },
      };
    },
    transcribe: (audioUrl = recorded.transcriptionVideoUrl) =>
      runBoundaryEffect(
        transcriptionsWorkflow.transcribeMedia(
          {
            audioUrl,
            metadata: { duration: DURATION } as never,
            identifiers: [identifier],
          },
          user.id,
        ),
      ),
    async stored() {
      const transcriptions = await backend.db.query(
        `select id, data->>'transcriptText' as text
           from public.media_transcriptions where $1 = any(identifiers)`,
        [identifier],
      );
      const { rows } = await backend.db.query<{ credits: number }>(
        `select (entitlements->>'usageBalancePaygMicros')::float8 as credits
           from public.user_profiles where id = $1`,
        [user.id],
      );
      return {
        transcriptions: transcriptions.rows,
        spent: credits - rows[0]!.credits,
      };
    },
  };
}

const price = getTranscriptionUsageMicrosForDurationSeconds(DURATION, {
  intervalSeconds: 300,
  centsPerHour: 60,
});
const text = recorded.transcriptionResponse.text!;
const recordedResult = { transcript: [], transcriptText: text } as never;

it.each<Loss>([
  { rpc: "memex_reserve_usage", times: 1 },
  { rpc: "memex_reserve_usage", times: 1, answerOnly: true },
  { rpc: "memex_store_reserved_transcription", times: 1 },
  { rpc: "memex_store_reserved_transcription", times: 1, answerOnly: true },
])("stores and charges one time after a loss of %o", async (loss) => {
  let calls = 0;
  const { transcribe, stored, holds } = await setUp(
    async () => {
      calls += 1;
      return recordedResult;
    },
    { credits: price, loss },
  );

  const { id } = await transcribe();

  expect(calls).toBe(1);
  expect(await stored()).toEqual({
    transcriptions: [{ id, text }],
    spent: price,
  });
  expect(await holds()).toEqual([]);
});

it("holds nothing when every answer to the reservation is lost", async () => {
  let calls = 0;
  const { transcribe, stored, holds } = await setUp(
    async () => {
      calls += 1;
      return recordedResult;
    },
    {
      credits: price,
      loss: { rpc: "memex_reserve_usage", times: 3, answerOnly: true },
    },
  );

  await expect(transcribe()).rejects.toThrow();
  expect(calls).toBe(0);
  expect(await holds()).toEqual([]);

  await transcribe();
  expect((await stored()).spent).toBe(price);
});

it("does not call the provider when the lock cannot be taken", async () => {
  let calls = 0;
  const { transcribe, stored, holds } = await setUp(
    async () => {
      calls += 1;
      return recordedResult;
    },
    {
      workOwnership: new PostgresWorkOwnershipService({
        createClient: async () => {
          throw new Error("The database refuses new sessions");
        },
        onError: () => undefined,
      }),
    },
  );

  await expect(transcribe()).rejects.toMatchObject({
    errorCode: "ENTITLEMENTS_UNAVAILABLE",
  });
  expect(calls).toBe(0);
  expect(await holds()).toEqual([]);
  expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
});

it("does not charge for a store that arrives after the release", async () => {
  const { holdPrice, stored } = await setUp(async () => recordedResult);

  const hold = await holdPrice();
  await hold.release();

  expect(await hold.store()).toBe("released");
  expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
});

it("charges one time when the reservation arrives again after the store", async () => {
  const { holdPrice, stored, holds } = await setUp(async () => recordedResult);

  const hold = await holdPrice();
  await hold.store();
  await hold.reserve();
  expect(await hold.store()).toBe("already_stored");

  expect(await stored()).toEqual({
    transcriptions: [{ id: expect.any(String), text }],
    spent: price,
  });
  expect(await holds()).toEqual([]);
});

it("does not hold credits again that others spent after a lost lock", async () => {
  const { holdPrice, spend, stored } = await setUp(async () => recordedResult, {
    credits: price,
  });

  const hold = await holdPrice();
  expect(await spend(1)).toBe("insufficient_usage_balance");
  await hold.loseLock();
  expect(await spend(price / 2)).toBe("ok");
  await hold.takeLockBack();
  expect(await spend(price / 4)).toBe("ok");

  // The provider was paid, so the text is kept for the credits that are left.
  await hold.store();
  expect(await stored()).toEqual({
    transcriptions: [{ id: expect.any(String), text }],
    spent: price,
  });
});

it("takes the whole rest of a balance with fractions of a micro", async () => {
  const { holdPrice, setBalance, balance } = await setUp(
    async () => recordedResult,
    { credits: price },
  );

  const hold = await holdPrice();
  await setBalance({ payg: 10.75, subscription: 10.75 });
  await hold.store();

  expect(await balance()).toEqual({ payg: 0, subscription: 0 });
});

it("stores after a lost lock while another reservation starts", async () => {
  const context = await setUp(async () => recordedResult, {
    credits: price * 2,
  });
  const { holdPrice, lockProfile, waitUntilBlocked } = context;

  const first = await holdPrice();
  await first.loseLock();
  // The reservation gets the profile first and then ends the first hold.
  const unlockProfile = await lockProfile();
  const second = holdPrice();
  await waitUntilBlocked("memex_reserve_usage");
  const stored = first.store();
  await waitUntilBlocked("memex_store_reserved_transcription");
  await unlockProfile();

  await second;
  expect(await stored).toBe("ok");
  expect(await context.stored()).toEqual({
    transcriptions: [{ id: expect.any(String), text }],
    spent: price,
  });
  expect(await context.holds()).toEqual([{ amount: price }]);
});

it("reports a provider that fails", async () => {
  const { transcribe, stored, holds } = await setUp(async () => {
    throw new Error("The provider is away");
  });

  await expect(transcribe()).rejects.toThrow(
    "Transcription failed: The provider is away",
  );
  expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
  expect(await holds()).toEqual([]);

  // The next try has the full balance again.
  await expect(transcribe()).rejects.toThrow("The provider is away");
  expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
});

it("costs nothing when the transcription cannot be stored", async () => {
  const { transcribe, stored, holds } = await setUp(
    async () => recordedResult,
    { loss: { rpc: "memex_store_reserved_transcription", times: 3 } },
  );

  await expect(transcribe()).rejects.toThrow("Transcription failed");
  expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
  expect(await holds()).toEqual([]);

  const { id } = await transcribe();
  expect(await stored()).toEqual({
    transcriptions: [{ id, text }],
    spent: price,
  });
});

it("keeps held credits from every other request", async () => {
  const spare = price / 2;
  const provider = Promise.withResolvers<never>();
  let calls = 0;
  const { transcribe, stored, spend, holds } = await setUp(
    () => {
      calls += 1;
      return provider.promise;
    },
    { credits: price + spare },
  );

  const first = transcribe();
  await expect.poll(() => calls).toBe(1);
  await expect(transcribe()).rejects.toMatchObject({
    name: "SaveInsufficientCreditsError",
  });
  await expect(spend(spare + 1)).resolves.toBe("insufficient_usage_balance");
  await expect(spend(spare)).resolves.toBe("ok");
  provider.resolve(recordedResult);

  const { id } = await first;
  expect(calls).toBe(1);
  expect(await stored()).toEqual({
    transcriptions: [{ id, text }],
    spent: price + spare,
  });
  expect(await holds()).toEqual([]);
});

it("frees the credits that a stopped server held", async () => {
  const { transcribe, stored, stopServerWithHold } = await setUp(
    async () => recordedResult,
    { credits: price },
  );

  await stopServerWithHold();
  const { id } = await transcribe();

  expect(await stored()).toEqual({
    transcriptions: [{ id, text }],
    spent: price,
  });
});

it.each(["file:///tmp/recording.mp3", "recording.mp3"])(
  "refuses the address %s before any credits are held",
  async (audioUrl) => {
    let calls = 0;
    const { transcribe, stored } = await setUp(async () => {
      calls += 1;
      throw new Error("The provider was asked");
    });

    await expect(transcribe(audioUrl)).rejects.toThrow(
      "Invalid audioUrl format",
    );
    expect(calls).toBe(0);
    expect(await stored()).toEqual({ transcriptions: [], spent: 0 });
  },
);
