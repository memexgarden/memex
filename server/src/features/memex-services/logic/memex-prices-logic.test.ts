import { createHash } from "node:crypto";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { MemexServicesStorage } from "../storage/memex-services-storage";
import { ProviderCredentialCryptoService } from "@app/common/features/provider-credentials/services/provider-credential-crypto-service";
import { MemexServicesCredentialLogic } from "./memex-services-credential-logic";
import { AvailablePlansLogic } from "../../entitlements/logic/available-plans-logic";
import { parseMemexPrices } from "@app/common/features/core/utils/billing/memex-services-prices";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { MemexPricesLogic } from "./memex-prices-logic";

async function setup() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const { storage } = setupDatabaseDeps({
    services: createTestBackendServices(),
  });
  return (id?: string) => storage.entitlements.readCatalog(id);
}

it("publishes the active database catalog on memex.garden", async () => {
  const logic = new MemexPricesLogic({
    memexGarden: null,
    readCatalog: await setup(),
  });
  expect(await Effect.runPromise(logic.read())).toMatchObject({
    catalog: { version: "v1", rates: { saveMicros: { web: 20000 } } },
    transcriptionCentsPerHour: { hosted: 60, selfHosted: 20 },
    contentFetchMicros: { youtube: 10000 },
    aiSearch: { packUsd: 10 },
  });
});
it("never substitutes local prices for unavailable managed services and shares a successful read", async () => {
  const readCatalog = await setup();
  let requests = 0;
  const logic = new MemexPricesLogic({
    readCatalog,
    memexGarden: {
      fetchPrices: () =>
        Effect.suspend(() => {
          if (++requests === 1) return Effect.fail(new Error("offline"));
          return Effect.succeed({
            contentFetchMicros: { youtube: 17 },
            aiSearch: {
              packUsd: 5,
              libraryEntries: 10,
              searches: 25,
              wordsPerCredit: 100,
            },
          });
        }),
    },
  });
  const read = () => Effect.runPromise(logic.read());
  await expect(read()).rejects.toThrow("offline");
  for (const response of [
    ...(await Promise.all([read(), read()])),
    await read(),
  ]) {
    expect(response).toMatchObject({
      selfHosted: true,
      catalog: { version: "v1" },
      contentFetchMicros: { youtube: 17 },
      aiSearch: { packUsd: 5 },
    });
  }
  expect(requests).toBe(2);
});

it("quotes connected services with the paying account's rates and keeps the local catalog", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const local = await backend.createUser();
  const payer = await backend.createUser();
  const hosted = setupDatabaseDeps({
    services: createTestBackendServices(),
  });
  const version = crypto.randomUUID();
  await backend.db.query(
    `insert into private.price_catalog(version,rates)
     select $1,jsonb_set(rates,'{contentFetchMicros,youtube}','71000')
     from private.price_catalog where version='v1'`,
    [version],
  );
  await backend.db.query(
    "insert into private.price_activation(user_id,version) values ($1,$2)",
    [payer.id, version],
  );
  // This singleton belongs to the instance. Keep it out of the shared hosted namespace.
  const instance = await openIsolatedDatabase();
  onTestFinished(() => instance.close());
  const credentials = new MemexServicesCredentialLogic({
    storage: new MemexServicesStorage({ db: instance.db }),
    services: {
      crypto: new ProviderCredentialCryptoService({
        encryptionKey: crypto.randomUUID(),
        encryptionKeyName: "test",
      }),
    },
  });
  const token = crypto.randomUUID();
  await Effect.runPromise(
    credentials.saveCredential({ kind: "instance-token", value: token }),
  );
  const plans = new AvailablePlansLogic({
    catalog: { isProductionApp: false, stripePriceIds: {} },
    readCatalog: (id) => hosted.storage.entitlements.readCatalog(id),
    selfHosted: true,
    getPriceSource: () =>
      credentials.getPriceSource(({ value }) =>
        hosted.memexServicesWorkflow
          .execute(
            { kind: "instance-token", token: value },
            { service: "prices" },
          )
          .pipe(Effect.map(parseMemexPrices)),
      ),
  });
  expect(await Effect.runPromise(plans.getAvailablePlans())).not.toHaveProperty(
    "managedPrices",
  );
  expect(
    await Effect.runPromise(plans.getAvailablePlans(local.id)),
  ).toHaveProperty("managedPrices", null);
  await Effect.runPromise(
    hosted.storage.memexServices.connect({
      userId: payer.id,
      instanceId: crypto.randomUUID(),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    }),
  );
  const result = await Effect.runPromise(plans.getAvailablePlans(local.id));
  expect(result).toMatchObject({
    catalog: {
      version: "v1",
      rates: { contentFetchMicros: { youtube: 10000 } },
    },
    managedPriceSource: expect.any(String),
    managedPrices: { contentFetchMicros: { youtube: 71000 } },
  });
  expect(result.managedPrices).not.toHaveProperty("catalog");
  const refresh = () => Effect.runPromise(plans.getAvailablePlans(local.id));
  expect((await refresh()).managedPriceSource).toBe(result.managedPriceSource);
  await Effect.runPromise(
    hosted.storage.memexServices.disconnect(
      createHash("sha256").update(token).digest("hex"),
    ),
  );
  const revoked = await refresh();
  expect(revoked.managedPrices).toBeNull();
  expect(revoked.managedPriceSource).toBeUndefined();

  const replacement = crypto.randomUUID();
  await Effect.runPromise(
    hosted.storage.memexServices.connect({
      userId: local.id,
      instanceId: crypto.randomUUID(),
      tokenDigest: createHash("sha256").update(replacement).digest("hex"),
    }),
  );
  await Effect.runPromise(
    credentials.saveCredential({ kind: "instance-token", value: replacement }),
  );
  const next = await refresh();
  expect(next.managedPrices?.contentFetchMicros.youtube).toBe(10000);
  expect(next.managedPriceSource).toBeTruthy();
  expect(next.managedPriceSource).not.toBe(result.managedPriceSource);
  expect((await refresh()).managedPriceSource).toBe(next.managedPriceSource);
}, 30000);
