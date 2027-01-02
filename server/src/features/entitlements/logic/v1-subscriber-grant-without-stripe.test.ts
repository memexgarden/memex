import { Effect } from "effect";
import { expect, it } from "vitest";
import { TestStripeService } from "../services/test-stripe-service";
import { V1SubscriberGrantLogic } from "./v1-subscriber-grant-logic";

async function signUpWithoutStripe(options: { isHosted?: boolean }) {
  const reports: unknown[] = [];
  const result = await Effect.runPromise(
    new V1SubscriberGrantLogic({
      storage: {},
      services: { stripe: new TestStripeService({ isConfigured: false }) },
      captureException: async (error: unknown) => {
        reports.push(error);
      },
      ...options,
    } as never).grantIfEligible({
      userId: "user-1",
      email: "reader@example.com",
      entitlements: null,
      now: 0,
    }),
  );
  return { result, reports };
}

it("reports missing Stripe on the hosted server and lets sign-up continue", async () => {
  const { result, reports } = await signUpWithoutStripe({ isHosted: true });
  expect(result).toEqual({ status: "not_eligible" });
  expect(reports).toEqual([
    expect.objectContaining({
      message: "Stripe is not configured, so v1 subscribers get no free year",
    }),
  ]);
});

it("reports nothing on a self-hosted server, which has no Stripe", async () => {
  const { result, reports } = await signUpWithoutStripe({});
  expect(result).toEqual({ status: "not_eligible" });
  expect(reports).toEqual([]);
});
