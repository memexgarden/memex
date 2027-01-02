/**
 * A sign-up on a server without Stripe settings, on the isolated backend.
 * Stripe and Sentry are test doubles.
 */
import { expect, it, onTestFinished } from "vitest";
import { SPECIAL_TAG_TYPES } from "@app/common/features/content-tags/types";
import { V1SubscriberGrantLogic } from "../../entitlements/logic/v1-subscriber-grant-logic";
import { createTestTwitterBot } from "../../twitter-bot/utils/test-twitter-bot-backend";
import { createTestBackend } from "../tests/api";
import { TestStripeService } from "../tests/test-services";
import { createUserInitializationWorkflow } from "./create-user-initialization-workflows";

const missingStripe = [
  new Error("Stripe is not configured, so v1 subscribers get no free year"),
  { context: "entitlements:v1-subscriber-grant" },
];

it.each([
  ["reports", true, [missingStripe]],
  ["does not report", false, []],
])(
  "%s missing Stripe at a sign-up when hosted is %s",
  async (_name, isHosted, expectedReports) => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const account = await backend.createUser({ initialize: false });
    const { storage, services: testServices } = createTestTwitterBot({
      stack: backend.stack,
    });
    const services = {
      ...testServices,
      stripe: new TestStripeService({ isConfigured: false }),
    };
    const reports: unknown[] = [];
    const { initializeUser } = createUserInitializationWorkflow(
      new V1SubscriberGrantLogic({
        storage,
        services,
        isHosted,
        captureException: async (...report) => {
          reports.push(report);
          return true;
        },
      }),
      storage,
    );

    await initializeUser({
      userId: account.id,
      email: account.email,
      now: Date.now(),
      storage,
      services,
    });

    const { rows } = await backend.db.query(
      `select email, entitlements->'v1CustomerFreeYearGrantedAt' as free_year,
              (select count(*)::int from public.user_tags where user_id = $1) as tags
         from public.user_profiles where id = $1`,
      [account.id],
    );
    expect(rows).toEqual([
      { email: account.email, free_year: null, tags: SPECIAL_TAG_TYPES.length },
    ]);
    expect(reports).toEqual(expectedReports);
  },
);
