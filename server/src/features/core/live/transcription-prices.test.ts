import { createTestBackendWorkflows } from "../tests/test-workflows";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { parseMemexPrices } from "@app/common/features/core/utils/billing/memex-services-prices";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend } from "../tests/api";
import { startTestFunctionRuntime } from "../tests/test-function-runtime";
import { createTestBackendServices } from "../tests/test-services";
import { createTranscriptionWorkflow } from "./create-transcription-workflow";
import { setupDatabaseDeps } from "./setup-deps";

// Keep hosted billing explicit even when the launcher sets an instance ID.
function hostedContext() {
  const deps = setupDatabaseDeps({ services: createTestBackendServices() });
  return {
    ...deps,
    ...createTestBackendWorkflows({ ...deps, selfHosted: false }),
  };
}

it.each([true, false])(
  "charges the rate published for selfHosted=%s",
  async (selfHosted) => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    pointBackendCodeAtNamespace(backend);
    const user = await backend.createUser();
    const balance = 10_000_000;
    const grant = await backend.serviceClient.rpc(
      "memex_patch_user_entitlements",
      {
        p_user_id: user.id,
        p_set_usage_balance_payg_micros: balance,
        p_set_usage_balance_subscription_micros: 0,
      },
    );
    expect(grant.error).toBeNull();
    const { storage, contentBillingWorkflow } = setupDatabaseDeps({
      services: createTestBackendServices(),
    });
    const transcriptionWorkflow = createTranscriptionWorkflow({
      storage,
      selfHosted,
      contentBilling: contentBillingWorkflow,
      readCatalog: (userId) => storage.entitlements.readCatalog(userId),
    });
    const charge = await Effect.runPromise(
      transcriptionWorkflow.prepareTranscriptionCharge({
        userId: user.id,
        durationSeconds: 4500,
        transcriptionQuality: "standard",
        action: "media_transcription",
        speakerId: true,
      }),
    );
    await Effect.runPromise(charge.complete());
    const profile = await backend.db.query(
      `select (entitlements->>'usageBalancePaygMicros')::float8 as credits
         from public.user_profiles where id = $1`,
      [user.id],
    );
    expect(profile.rows).toEqual([
      { credits: balance - (selfHosted ? 250_000 : 750_000) },
    ]);
  },
);

it("prices direct library saves with the hosted hourly rate published by the API", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const runtime = await startTestFunctionRuntime(
    backend.stack,
    {},
    { hosted: true },
  );
  onTestFinished(() => runtime.close());
  const response = await fetch(`${runtime.functionsUrl}/prices`);
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  const rates = parseMemexPrices(body).transcriptionCentsPerHour;
  expect(rates).toEqual({ hosted: 60, selfHosted: 20 });
  for (const [type, duration, micros] of [
    ["instagram", 3600, 600_000],
    ["tiktok", 301, 100_000],
    ["rumble", 0, 20_000],
  ] as const) {
    const id = crypto.randomUUID();
    try {
      await backend.db.query(
        "insert into public.content_entities (id, type, external_id, metadata) values ($1,$2,$3,$4)",
        [id, type, id, { media: [{ type: "video", duration }] }],
      );
      const result = await backend.serviceClient.rpc(
        "memex_direct_library_save_charge_micros",
        { p_content_entity_id: id },
      );
      expect(result.error).toBeNull();
      expect(result.data).toBe(micros);
    } finally {
      await backend.db.query(
        "delete from public.content_entities where id=$1",
        [id],
      );
    }
  }
});

it("pins the quote through a rollback and records the version with the debit", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  const version = crypto.randomUUID();
  await backend.db.query(
    `insert into private.price_catalog(version,rates)
    select $1,jsonb_set(jsonb_set(rates,'{transcriptionCentsPerHour,hosted}','37'),'{saveMicros,web}','73000')
    from private.price_catalog where version='v1'`,
    [version],
  );
  const activate = (id: string | null) =>
    backend.db.query(
      "insert into private.price_activation(user_id,version) values ($1,$2)",
      [user.id, id],
    );
  const context = hostedContext();
  const price = () =>
    context.contentBillingWorkflow.resolveLibrarySaveChargeMicros({
      userId: user.id,
      contentType: "web",
    });
  expect((await Effect.runPromise(price())).chargeMicros).toBe(20000);
  await activate(version);
  const plans = await backend.callFunction<{ catalog: { version: string } }>(
    "get-available-plans",
    { as: user, body: {} },
  );
  expect(plans.body.catalog.version).toBe(version);
  expect((await Effect.runPromise(price())).chargeMicros).toBe(73000);
  expect(
    (await Effect.runPromise(context.contentApiWorkflow.prices.read(user.id)))
      .catalog?.version,
  ).toBe(version);
  const charge = await Effect.runPromise(
    context.transcriptionWorkflow.prepareTranscriptionCharge({
      userId: user.id,
      durationSeconds: 3600,
      transcriptionQuality: "standard",
      action: "media_transcription",
    }),
  );
  const quote = await Effect.runPromise(price());
  await activate(null);
  const pageId = crypto.randomUUID();
  await backend.db.query(
    "insert into public.content_entities (id,type,external_id,metadata) values ($1,'web',$2,'{}')",
    [pageId, pageId],
  );
  await context.storage.pageInteractions.saveUserLibraryEntry({
    userId: user.id,
    contentEntityId: pageId,
    ...quote,
  });
  expect((await Effect.runPromise(price())).chargeMicros).toBe(20000);
  await Effect.runPromise(charge.complete());
  const ledger = await backend.db.query(
    "select version,amount_micros::int as amount from private.usage_debits where user_id=$1 and version=$2 order by amount",
    [user.id, version],
  );
  expect(ledger.rows).toEqual([
    { version, amount: 73000 },
    { version, amount: 370000 },
  ]);
  await expect(
    backend.db.query(
      "update private.price_catalog set rates='{}' where version=$1",
      [version],
    ),
  ).rejects.toThrow("immutable");
  await expect(
    backend.db.query(
      "insert into private.price_catalog(version,rates) values ($1,'{}')",
      [crypto.randomUUID()],
    ),
  ).rejects.toThrow("pricing fields");
});

it("charges a PDF library save by its page count", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  const id = crypto.randomUUID();
  await backend.db.query(
    "insert into public.content_entities (id,type,external_id,metadata) values ($1,'pdf',$2,$3)",
    [id, id, { page_count: 12 }],
  );
  await backend.db.query(
    `insert into public.shared_resources (owner_user_id, resource_type, resource_id, access_mode)
     values ($1, 'library_entry', $2, 'public')`,
    [user.id, id],
  );
  const workflows = hostedContext();
  await Effect.runPromise(
    workflows.pageInteractionsRuntimeWorkflow.saveUserLibraryEntry({
      input: { contentEntityId: id },
      userId: user.id,
      isOpenThroughShare: () => Effect.succeed(false),
      syncSearchContentUserIds: () => Effect.void,
      syncSocialTargets: async () => {},
    }),
  );
  const debits = await backend.db.query(
    "select amount_micros::int as amount from private.usage_debits where user_id=$1",
    [user.id],
  );
  expect(debits.rows).toEqual([{ amount: 60000 }]);
});

it("a self-hosted instance does not bill a library save", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  const charge = { userId: user.id, contentType: "pdf", pdfPageCount: 5 };
  const hosted = hostedContext();
  const selfHosted = createTestBackendWorkflows({
    ...hosted,
    selfHosted: true,
  });

  for (const read of [
    (workflows: typeof selfHosted) =>
      workflows.contentBillingWorkflow.resolveLibrarySaveChargeMicros(charge),
    (workflows: typeof selfHosted) =>
      workflows.pageInteractionsRuntimeWorkflow.saveBilling.resolveLibrarySaveChargeMicros(
        charge,
      ),
  ]) {
    expect((await Effect.runPromise(read(hosted))).chargeMicros).toBe(20000);
    expect((await Effect.runPromise(read(selfHosted))).chargeMicros).toBe(0);
  }
});
