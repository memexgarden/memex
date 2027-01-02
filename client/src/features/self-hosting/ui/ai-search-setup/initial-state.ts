import { formatEmbeddingPrice } from "@app/common/features/core/utils/billing/published-prices";
import type { FeatureSettingsReader } from "../../types";
import type { AiSearchSetupState } from "./types";

export function cachedPrices(
  features: FeatureSettingsReader,
  origin: string,
): Pick<AiSearchSetupState, "embeddingPrice" | "pricesError"> {
  const { pricesByOrigin, pricesLoadErrorByOrigin } = features.state;
  const prices = pricesByOrigin[origin];
  return {
    embeddingPrice: prices ? formatEmbeddingPrice(prices) : null,
    pricesError: prices ? null : (pricesLoadErrorByOrigin[origin] ?? null),
  };
}

export function initialSetup(
  features: FeatureSettingsReader,
  origin: string,
): AiSearchSetupState {
  return {
    open: false,
    offerCheck: "idle",
    step: "loading",
    noCreditsLeft: false,
    error: null,
    apiKeyError: null,
    payment: "memex-credits",
    apiKey: "",
    saving: false,
    unindexedItems: 0,
    pdfsWithoutKey: 0,
    backfill: false,
    needsRestart: false,
    ...cachedPrices(features, origin),
    saveKeyState: "pristine",
    saveKeyError: null,
    openMemexGardenState: "pristine",
    openMemexGardenError: null,
    finishState: "pristine",
    finishError: null,
  };
}
