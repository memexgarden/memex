import { USAGE_MICROS_PER_CREDIT } from "../../../usage-pricing/types";
import type {
  BillingPlanId,
  BillingPlanTierId,
} from "@app/common/features/entitlements/types";
import {
  normalizeUsageMicros,
  USD_MICROS_PER_USD,
  USAGE_BALANCE_EPSILON_MICROS,
} from "@app/common/features/usage-pricing/types";

export {
  normalizeUsageMicros,
  usdToUsageMicros,
} from "@app/common/features/usage-pricing/types";

const USAGE_MICROS_PER_USD = USD_MICROS_PER_USD;

const BILLING_TIERS = {
  starter: true,
  reader: true,
  unlimited: true,
  creator: true,
  analyst: true,
  byok: true,
  lifetime: true,
  credits: true,
  selfhost: true,
} satisfies Record<BillingPlanTierId, true>;

const DEFAULT_USAGE_BALANCE_TIER_ID: BillingPlanTierId = "starter";

export function getTotalUsageBalanceMicros(
  balance:
    | {
        usageBalancePaygMicros?: number | null;
        usageBalanceSubscriptionMicros?: number | null;
      }
    | null
    | undefined,
): number {
  return (
    normalizeUsageMicros(balance?.usageBalancePaygMicros) +
    normalizeUsageMicros(balance?.usageBalanceSubscriptionMicros)
  );
}

export function hasSufficientUsageBalanceMicros(
  totalMicros: number | null | undefined,
  requiredMicros: number | null | undefined,
): boolean {
  const normalizedRequired = normalizeUsageMicros(requiredMicros);
  if (normalizedRequired === 0) {
    return true;
  }

  return (
    normalizeUsageMicros(totalMicros) + USAGE_BALANCE_EPSILON_MICROS >=
    normalizedRequired
  );
}

export function resolveBillingPlanTierIdFromPlanId(
  planId?: BillingPlanId | null,
): BillingPlanTierId {
  if (!planId) {
    return DEFAULT_USAGE_BALANCE_TIER_ID;
  }

  if (planId === "lifetime") {
    return "lifetime";
  }

  const normalizedPlanId = planId.startsWith("legacy-")
    ? planId.slice("legacy-".length)
    : planId;
  const tierId = normalizedPlanId.split("-")[0];

  return isBillingPlanTierId(tierId) ? tierId : DEFAULT_USAGE_BALANCE_TIER_ID;
}

export function usageMicrosToUsd(micros: number): number {
  return normalizeUsageMicros(micros) / USAGE_MICROS_PER_USD;
}

export function creditsToUsageMicros(credits: number): number {
  if (!Number.isFinite(credits) || credits <= 0) {
    return 0;
  }

  return Math.round(credits * USAGE_MICROS_PER_CREDIT);
}

// Balances can hold fractions of a credit (transcription is billed in
// blocks), so whole credits are rounded down for display.
export function usageMicrosToCredits(micros: number): number {
  return Math.floor(normalizeUsageMicros(micros) / USAGE_MICROS_PER_CREDIT);
}

export function formatCredits(micros: number): string {
  return usageMicrosToCredits(micros).toLocaleString("en-US");
}

// A catalog price can be as small as one micro. Balance rounding would hide it.
export function formatCatalogPrice(micros: number): string {
  return (micros / USAGE_MICROS_PER_CREDIT).toLocaleString("en-US", {
    maximumFractionDigits: 4,
  });
}

export function formatCreditsCompact(micros: number): string {
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(usageMicrosToCredits(micros));
}

export function formatUsageBalanceUsd(
  micros: number,
  options?: {
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
  },
): string {
  const formattedAmount = usageMicrosToUsd(micros).toLocaleString("en-US", {
    minimumFractionDigits: options?.minimumFractionDigits ?? 2,
    maximumFractionDigits: options?.maximumFractionDigits ?? 4,
  });

  return `$${formattedAmount}`;
}

function isBillingPlanTierId(value: string): value is BillingPlanTierId {
  return Object.prototype.hasOwnProperty.call(BILLING_TIERS, value);
}
