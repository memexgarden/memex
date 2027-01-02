import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";

const segment = { text: "Hello", offset: 0, duration: 1 };

async function createVideo(
  balance: { payg: number; subscription: number },
  media: Record<string, unknown> = {},
) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  const granted = await backend.serviceClient.rpc(
    "memex_patch_user_entitlements",
    {
      p_user_id: user.id,
      p_set_usage_balance_payg_micros: balance.payg,
      p_set_usage_balance_subscription_micros: balance.subscription,
    },
  );
  expect(granted.error).toBeNull();
  const contentEntityId = randomUUID();
  await backend.db.query(
    `insert into public.content_entities (id, type, external_id, user_id, metadata)
       values ($1, 'twitter', $2, $3, $4)`,
    [
      contentEntityId,
      contentEntityId,
      user.id,
      { media: [{ type: "video", ...media }] },
    ],
  );
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_entities where id = $1",
      [contentEntityId],
    );
  });
  const { storage } = setupDatabaseDeps({
    services: createTestBackendServices(),
  });
  const { version } = await Effect.runPromise(
    storage.entitlements.readCatalog(user.id),
  );
  return {
    version,
    store: (usageMicros: number, mediaIndex = 0) =>
      Effect.runPromise(
        storage.pageInteractions.storeChargedTranscript({
          contentEntityId,
          mediaIndex,
          patch: {
            transcript: { en: [segment] },
            transcript_status: "available",
          },
          debit: { userId: user.id, usageMicros, priceVersion: version },
        }),
      ),
    async read() {
      const { rows } = await backend.db.query<{
        status: string | null;
        balance: number;
      }>(
        `select e.metadata #>> '{media,0,transcript_status}' as status,
                (p.entitlements->>'usageBalancePaygMicros')::float8
                  + (p.entitlements->>'usageBalanceSubscriptionMicros')::float8
                  as balance
           from public.content_entities e
           join public.user_profiles p on p.id = $2
          where e.id = $1`,
        [contentEntityId, user.id],
      );
      const debits = await backend.db.query<{
        version: string;
        amount: number;
      }>(
        `select version, amount_micros::float8 as amount
           from private.usage_debits where user_id = $1`,
        [user.id],
      );
      return { ...rows[0], debits: debits.rows };
    },
  };
}

it("debits one time when the same transcript is sent again", async () => {
  const video = await createVideo({ payg: 1_000, subscription: 500 });

  await expect(video.store(700)).resolves.toBe("ok");
  await expect(video.store(700)).resolves.toBe("already_stored");

  await expect(video.read()).resolves.toEqual({
    status: "available",
    balance: 800,
    debits: [{ version: video.version, amount: 700 }],
  });
});

it("takes the rest of a balance that is too small and keeps the transcript", async () => {
  const video = await createVideo({ payg: 100, subscription: 200 });

  await expect(video.store(700)).resolves.toBe("ok");

  await expect(video.read()).resolves.toEqual({
    status: "available",
    balance: 0,
    debits: [{ version: video.version, amount: 300 }],
  });
});

it("debits nothing when the transcript cannot be stored", async () => {
  const video = await createVideo({ payg: 1_000, subscription: 0 });

  await expect(video.store(700, 5)).rejects.toMatchObject({
    message: expect.stringContaining("no media item at index 5"),
  });

  await expect(video.read()).resolves.toEqual({
    status: null,
    balance: 1_000,
    debits: [],
  });
});

it("replaces a reference to a transcript that cannot be loaded", async () => {
  const video = await createVideo(
    { payg: 1_000, subscription: 0 },
    { transcript_ref: { languages: ["en"] } },
  );

  await expect(video.store(700)).resolves.toBe("ok");
  await expect(video.store(700)).resolves.toBe("already_stored");

  await expect(video.read()).resolves.toMatchObject({
    status: "available",
    balance: 300,
  });
});
