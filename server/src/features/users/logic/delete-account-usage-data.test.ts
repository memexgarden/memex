/**
 * What the deletion of an account does with its usage data, on the isolated
 * backend with its real sign-in. PostHog and Stripe are test doubles.
 */
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import type { ProductAnalyticsConfig } from "@app/common/features/product-analytics/types";
import { expect, onTestFinished, test } from "vitest";
import { TestAuthAdminService } from "../../auth/services/test-auth-admin-service";
import { createBackendStorage } from "../../core/live/backend-storage";
import { openObjectStorage } from "../../core/live/object-storage";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createTestBackendWorkflows } from "../../core/tests/test-workflows";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { TestStripeService } from "../../entitlements/services/test-stripe-service";
import { TestProductAnalyticsService } from "../../product-analytics/services/test-product-analytics-service";
import { QdrantSearchStorage } from "../../search/storage/qdrant-search-storage";
import { XSyncStorage } from "../../x-sync/storage/x-sync-storage";

const YES = "2027-01-31T12:00:00.000Z";
const LATER_NO = "2027-02-01T12:00:00.000Z";
const DELETION_KEY = "5e".repeat(32);

async function setupAccount(choice?: Partial<ProductAnalyticsConfig>) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const { id } = await backend.createUser();
  if (choice)
    await backend.db.query(
      `update public.user_profiles
          set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb
        where id = $1`,
      [id, JSON.stringify({ productAnalytics: choice })],
    );
  const { serviceClient: db, stack } = backend;
  const storage = createBackendStorage({
    db,
    initDb: () => undefined,
    getServerTimestamp: Date.now,
    ...openObjectStorage({
      publicOrigin: stack.baseUrl,
      serviceKey: stack.serviceRoleKey,
      fetch,
    }),
    xSync: new XSyncStorage({ db, encryptionKey: "" }),
    searchQdrant: new QdrantSearchStorage({
      endpoint: stack.qdrantUrl,
      apiKey: stack.qdrantApiKey,
      collection: stack.qdrantCollection,
      fetch,
    }),
  });
  return {
    id,
    /** What is left of the account. */
    count: async () => {
      const { rows } = await backend.db.query(
        `select
           (select count(*)::int from memex_auth."user" where id = $1) as sign_ins,
           (select count(*)::int from public.user_profiles where id = $1) as profiles`,
        [id],
      );
      return rows[0];
    },
    remove: (productAnalytics: TestProductAnalyticsService) => {
      const { usersWorkflow } = createTestBackendWorkflows({
        db,
        storage,
        getServerTimestamp: Date.now,
        services: {
          ...createTestBackendServices({ db }),
          authAdmin: new TestAuthAdminService(stack),
          stripe: new TestStripeService(),
          logger: new MemoryLoggerService(),
          productAnalytics,
        },
      });
      return runBoundaryEffect(usersWorkflow.deleteUserAccount.execute(id));
    },
  };
}

test.each<{
  account: string;
  choice?: Partial<ProductAnalyticsConfig>;
  deletionKey: string | null;
}>([
  { account: "never chose", deletionKey: null },
  {
    account: "agreed on hosted Memex",
    choice: { consent: "granted", decidedAt: YES },
    deletionKey: null,
  },
  {
    account: "agreed on a self-hosted server and later said no",
    choice: {
      consent: "denied",
      decidedAt: LATER_NO,
      deletionKey: DELETION_KEY,
    },
    deletionKey: DELETION_KEY,
  },
])(
  "deletes the usage data of an account that $account",
  async ({ choice, deletionKey }) => {
    const account = await setupAccount(choice);
    const productAnalytics = new TestProductAnalyticsService();
    await account.remove(productAnalytics);
    expect(productAnalytics.deleted).toEqual([
      { userId: account.id, deletionKey },
    ]);
    expect(await account.count()).toEqual({ sign_ins: 0, profiles: 0 });
  },
);

test("keeps the account when its usage data cannot be deleted, so the person can try again", async () => {
  const account = await setupAccount({ consent: "granted", decidedAt: YES });
  const offline = new TestProductAnalyticsService({
    error: new Error("offline"),
  });
  await expect(account.remove(offline)).rejects.toThrow(
    "Failed to delete user account",
  );
  expect(await account.count()).toEqual({ sign_ins: 1, profiles: 1 });

  await account.remove(new TestProductAnalyticsService());
  expect(await account.count()).toEqual({ sign_ins: 0, profiles: 0 });
});
