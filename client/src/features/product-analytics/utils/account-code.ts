import type { CryptoServiceInterface } from "@app/common/features/core/services/types";
import type {
  AnalyticsConsent,
  MeasuredServer,
} from "@app/common/features/product-analytics/types";
import {
  createDeletionKey,
  createHostedAnalyticsId,
  createSelfHostedAnalyticsId,
} from "@app/common/features/product-analytics/utils/analytics-id";
import { Effect } from "effect";

/** Only a yes on a self-hosted server needs one: the code comes from it there. */
export const createKeyOfAnswer = (
  consent: AnalyticsConsent,
  {
    server,
    services,
  }: {
    server: MeasuredServer | null;
    services: { crypto: Pick<CryptoServiceInterface, "randomBytes"> };
  },
): string | null =>
  consent === "granted" && server === "self-hosted"
    ? createDeletionKey(services.crypto)
    : null;

/** The code of an account at PostHog. */
export function getAccountCode({
  crypto,
  server,
  accountId,
  deletionKey,
}: {
  crypto: Pick<CryptoServiceInterface, "digest">;
  server: MeasuredServer | null;
  accountId: string;
  deletionKey: string | null;
}): Effect.Effect<string | null, unknown> {
  if (server === "hosted") return createHostedAnalyticsId(crypto, accountId);
  // Without its key an account has no code, and nothing is sent.
  return server && deletionKey
    ? createSelfHostedAnalyticsId(crypto, deletionKey)
    : Effect.succeed(null);
}
