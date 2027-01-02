import type { MemexPrices } from "@app/common/features/memex-services/types";
// What memex.garden charges for its services. memex.garden publishes these at
// /api/prices, and a self-hosted server shows what it reads there, so a price
// change on memex.garden needs no update of the servers.

import { z } from "zod";
import { priceCatalogSchema } from "./price-catalog-schema";

export {
  MEMEX_PRICES_FUNCTION,
  formatAiSearchEstimate,
  formatEmbeddingPrice,
  publishedPrices,
} from "./published-prices";

const amount = z.number().finite().nonnegative();
const cents = z.number().int().positive().max(100_000_000);
const transcriptionRates = z.object({ hosted: cents, selfHosted: cents });

const memexPricesSchema = z.object({
  catalog: priceCatalogSchema.optional(),
  transcriptionCentsPerHour: transcriptionRates.optional(),
  selfHosted: z.boolean().optional(),
  contentFetchMicros: z.record(z.string(), amount),
  aiSearch: z.object({
    packUsd: amount,
    libraryEntries: amount,
    searches: amount,
    wordsPerCredit: amount,
  }),
});

/** The prices in a response of memex.garden; throws when it is not a price list. */
export const parseMemexPrices = (value: unknown): MemexPrices =>
  memexPricesSchema.parse(value);
