import { Effect } from "effect";
import type {
  AvailablePlan,
  CurrentBillingSummary,
} from "@app/common/features/entitlements/types";
import { Logic } from "@app/common/features/core/logic/logic";
import { normalizeMemexPublicOrigin } from "@app/common/features/core/utils/public-endpoints";
import type { BackendLogicProps } from "../../core/handlers/types";
import type { UsersAccountLogic } from "../../users/types";
import {
  buildAvailablePlans,
  resolveAvailablePlanById,
  resolveBillingPlanByPriceId,
} from "../utils/billing-catalog";
import {
  isLifetimeBillingPlan,
  PAYG_BILLING_PLAN_ID,
} from "@app/common/features/core/utils/billing/billing-plan-catalog";
import { USAGE_MICROS_PER_CREDIT } from "@app/common/features/usage-pricing/types";
import type { UsageEntitlement } from "@app/common/features/entitlements/storage/types";
import { isFreeTrialActive } from "@app/common/features/core/utils/billing/free-trial";
import type { BillingCatalogConfig } from "../types";

function buildTrialSummary(
  credits: number,
  manageUrl: string,
  entitlement?: UsageEntitlement | null,
): CurrentBillingSummary {
  return {
    kind: "trial",
    planName:
      entitlement == null || isFreeTrialActive(entitlement)
        ? "Free trial"
        : "Free trial ended",
    usageBalanceMicrosIncluded: credits * USAGE_MICROS_PER_CREDIT,
    trialEndsAt: null,
    manageUrl,
    nextRenewalAt: null,
  };
}

function getPlanSubtext(
  plan: AvailablePlan | null,
): CurrentBillingSummary["planSubtext"] {
  return plan?.billingPeriod === "monthly" || plan?.billingPeriod === "yearly"
    ? plan.billingPeriod
    : null;
}

function buildSummaryFromPlan(params: {
  plan: AvailablePlan;
  manageUrl: string;
  nextRenewalAt?: string | null;
}): CurrentBillingSummary {
  return {
    kind: isLifetimeBillingPlan(params.plan.id)
      ? "lifetime"
      : params.plan.isSubscription
        ? "subscription"
        : "payg",
    planName: isLifetimeBillingPlan(params.plan.id)
      ? params.plan.planName
      : params.plan.isSubscription
        ? params.plan.planName
        : "Pay as you go",
    planSubtext: getPlanSubtext(params.plan),
    usageBalanceMicrosIncluded: params.plan.usageBalanceMicrosIncluded,
    nextRenewalAt: params.nextRenewalAt ?? null,
    manageUrl: params.manageUrl,
  };
}

type BillingSummaryDeps = BackendLogicProps<"entitlements", "stripe"> & {
  users: Pick<UsersAccountLogic, "getUserEffect">;
  catalog: BillingCatalogConfig;
  webAppOrigin: string;
};

export class EntitlementsBillingSummaryLogic extends Logic<
  BillingSummaryDeps,
  Record<string, never>
> {
  constructor(deps: BillingSummaryDeps) {
    super({ deps, initialState: {} });
  }

  getCurrentBillingSummary(
    userId: string | null,
  ): Effect.Effect<CurrentBillingSummary, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { users, services, catalog, webAppOrigin } = this.deps;

      if (!userId) {
        return yield* Effect.fail(new Error("User must be authenticated"));
      }

      const pricing = yield* this.deps.storage.entitlements.readCatalog(userId);
      const manageUrl = `${normalizeMemexPublicOrigin(webAppOrigin)}/dashboard?pricing=1`;
      const user = yield* users.getUserEffect(userId);
      if (!user) {
        return buildTrialSummary(pricing.rates.trialCredits, manageUrl);
      }

      if (user.entitlements?.currentPlanId === PAYG_BILLING_PLAN_ID) {
        return {
          kind: "payg",
          planName: "Pay as you go",
          usageBalanceMicrosIncluded: 0,
          manageUrl,
          nextRenewalAt: null,
        };
      }

      const availablePlans = buildAvailablePlans(catalog, pricing);
      const storedPlan = resolveAvailablePlanById(
        availablePlans,
        user.entitlements?.currentPlanId,
      );

      const billingId = user.entitlements?.lemonsqueezyId?.trim();

      if (billingId && (storedPlan == null || storedPlan.isSubscription)) {
        const priceIds =
          yield* services.stripe.getSubscriptionPriceIds(billingId);
        const stripePlan = priceIds
          .map((priceId) =>
            resolveAvailablePlanById(
              availablePlans,
              resolveBillingPlanByPriceId(priceId, catalog.stripePriceIds)?.id,
            ),
          )
          .find((plan): plan is AvailablePlan => plan != null);

        if (stripePlan) {
          return buildSummaryFromPlan({
            plan: stripePlan,
            manageUrl,
          });
        }
      }

      if (storedPlan) {
        return buildSummaryFromPlan({
          plan: storedPlan,
          manageUrl,
        });
      }

      return buildTrialSummary(
        pricing.rates.trialCredits,
        manageUrl,
        user.entitlements,
      );
    });
  }
}
