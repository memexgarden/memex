import type { UsageEntitlement } from "@app/common/features/entitlements/storage/types";
import type { CurrentBillingSummary } from "@app/common/features/entitlements/types";
import { USAGE_MICROS_PER_CREDIT } from "@app/common/features/usage-pricing/types";
import {
  pricePlan,
  type PriceCatalog,
  isLifetimeBillingPlan,
  resolveBillingPlanCatalogEntry,
} from "@app/common/features/core/utils/billing/billing-plan-catalog";
const FALLBACK_BILLING_URL = "https://memex.garden/dashboard?pricing=1";
export function getFallbackBillingSummary(params: {
  catalog?: PriceCatalog;
  entitlements: UsageEntitlement | null | undefined;
}): CurrentBillingSummary {
  const plan = resolveBillingPlanCatalogEntry(
    params.entitlements?.currentPlanId,
  );
  if (plan) {
    const offer = params.catalog ? pricePlan(plan, params.catalog) : undefined;
    const isLifetime = isLifetimeBillingPlan(plan.id);
    return {
      kind: isLifetime
        ? "lifetime"
        : plan.isSubscription
          ? "subscription"
          : "payg",
      planName: offer?.planName ?? plan.planName,
      usageBalanceMicrosIncluded: offer?.usageBalanceMicrosIncluded ?? 0,
      manageUrl: FALLBACK_BILLING_URL,
      nextRenewalAt: isLifetime ? getNextMonthStartIso() : null,
      planSubtext:
        plan.billingPeriod === "monthly" || plan.billingPeriod === "yearly"
          ? plan.billingPeriod
          : null,
    };
  }
  if (
    params.entitlements?.status === "active" &&
    (params.entitlements.usageBalanceSubscriptionMicros ?? 0) > 0
  ) {
    return {
      kind: "subscription",
      planName: "Subscription",
      usageBalanceMicrosIncluded:
        params.entitlements.usageBalanceSubscriptionMicros ?? 0,
      manageUrl: FALLBACK_BILLING_URL,
      nextRenewalAt: null,
      planSubtext: null,
    };
  }
  return {
    kind: "trial",
    planName: "Trial",
    usageBalanceMicrosIncluded:
      (params.catalog?.rates.trialCredits ?? 0) * USAGE_MICROS_PER_CREDIT,
    manageUrl: FALLBACK_BILLING_URL,
    nextRenewalAt: null,
    planSubtext: null,
  };
}
export function formatNextRenewal(nextRenewalAt?: string | null): string {
  if (!nextRenewalAt) {
    return "No renewal";
  }
  const parsed = Date.parse(nextRenewalAt);
  if (!Number.isFinite(parsed)) {
    return "Unavailable";
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
  }).format(parsed);
}
function getNextMonthStartIso(now: number = Date.now()): string {
  const currentDate = new Date(now);
  const nextMonthStart = new Date(
    currentDate.getFullYear(),
    currentDate.getMonth() + 1,
    1,
    12,
    0,
    0,
    0,
  );
  return nextMonthStart.toISOString();
}
export function getBillingRenewalLabel(summary: CurrentBillingSummary): string {
  return summary.kind === "lifetime" ? "Refreshes at" : "Next renewal";
}
