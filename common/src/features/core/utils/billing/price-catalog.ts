import { z } from "zod";
import type {
  BillingPlanCatalogEntry,
  BillingPlanDefinition,
} from "./billing-plan-catalog";
import { USAGE_MICROS_PER_CREDIT } from "../../../usage-pricing/types";

const amount = z.number().int().nonnegative().max(100_000_000);
const positive = amount.positive();
const prices = z.record(z.string(), positive);
export const priceCatalogSchema = z.object({
  version: z.string().min(1),
  rates: z.object({
    saveMicros: prices,
    contentFetchMicros: prices,
    ownKeyMicros: positive,
    pdfBlockMicros: positive,
    pdfPages: positive,
    videoMinimumMicros: positive,
    transcriptionSeconds: positive.refine((seconds) => 3600 % seconds === 0),
    transcriptionCentsPerHour: z.object({
      hosted: positive,
      selfHosted: positive,
    }),
    premiumCentsPerHour: positive,
    apiRequestMicros: amount,
    trialCredits: positive,
    ai: z.object({
      serviceMultiplier: positive,
      minimumMicros: positive,
      perThousandTokensMicros: positive,
    }),
    plans: z.record(
      z.string(),
      z.object({
        amountCents: positive,
        credits: amount,
        appStoreCents: positive.optional(),
      }),
    ),
  }),
});
export type PriceCatalog = z.infer<typeof priceCatalogSchema>;
export type PriceRates = PriceCatalog["rates"];

export function pricePlan(
  plan: BillingPlanDefinition,
  catalog: PriceCatalog,
): BillingPlanCatalogEntry {
  const terms = catalog.rates.plans[plan.id];
  if (!terms) throw new Error("Missing pricing for " + plan.id);
  return {
    ...plan,
    version: catalog.version,
    amount: terms.amountCents / 100,
    planName:
      plan.tierId === "credits"
        ? terms.credits.toLocaleString("en-US") + " credits"
        : plan.planName,
    usageBalanceMicrosIncluded: terms.credits * USAGE_MICROS_PER_CREDIT,
  };
}
