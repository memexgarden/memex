import type { z } from "zod";
import type {
  BillingPlanCatalogEntry,
  BillingPlanDefinition,
} from "./billing-plan-catalog";
import type { priceCatalogSchema } from "./price-catalog-schema";
import { USAGE_MICROS_PER_CREDIT } from "../../../usage-pricing/types";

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
