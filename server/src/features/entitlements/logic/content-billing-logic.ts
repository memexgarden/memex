import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { isDurationPricedVideo } from "@app/common/features/core/utils/billing/content-save-prices";

import {
  getTotalUsageBalanceMicros,
  hasSufficientUsageBalanceMicros,
  normalizeUsageMicros,
} from "@app/common/features/core/utils/billing/usage-balance";
import type { BackendLogicProps } from "../../core/handlers/types";
import { readEffect } from "../../core/utils/read-effect";
import type { UsersAccountLogic } from "../../users/types";
import {
  EntitlementsUnavailableError,
  SaveInsufficientCreditsError,
} from "../utils/content-billing";

type ContentBillingLogicDeps = BackendLogicProps<"entitlements"> & {
  users: Pick<
    UsersAccountLogic,
    | "getEntitlement"
    | "getEntitlementResolution"
    | "consumeUsageBalanceAtomically"
  >;
  xCredentials: {
    getCredentialStatus(
      userId: string,
    ): Promise<{ configured: boolean; valid: boolean }>;
  };
  selfHosted: boolean;
};

export class ContentBillingLogic extends Logic<
  ContentBillingLogicDeps,
  Record<string, never>
> {
  constructor(deps: ContentBillingLogicDeps) {
    super({ deps, initialState: {} });
  }

  getTotalRemainingUsageBalanceMicros(
    userId: string,
  ): Effect.Effect<number, unknown> {
    return readEffect((signal) =>
      this.deps.users.getEntitlement(userId, { signal }),
    ).pipe(Effect.map(getTotalUsageBalanceMicros));
  }

  readCatalog(userId: string) {
    return this.deps.storage.entitlements.readCatalog(userId);
  }
  // For duration-priced video this is only an affordability check. PostgreSQL
  // resolves the actual price and version together from the stored media.
  resolveLibrarySaveChargeMicros(params: {
    userId: string;
    contentType: string;
    pdfPageCount?: number | null;
    skipBilling?: boolean;
  }): Effect.Effect<{ chargeMicros: number; priceVersion?: string }, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (params.skipBilling || this.deps.selfHosted) {
        return { chargeMicros: 0 };
      }

      const { rates, version: priceVersion } = yield* this.readCatalog(
        params.userId,
      );
      if (params.contentType === "pdf") {
        const pages = params.pdfPageCount;
        return {
          priceVersion,
          chargeMicros:
            Math.ceil(
              (pages && Number.isFinite(pages) && pages > 0 ? pages : 1) /
                rates.pdfPages,
            ) * rates.pdfBlockMicros,
        };
      }
      if (isDurationPricedVideo(params.contentType))
        return { chargeMicros: rates.videoMinimumMicros };
      const listPriceMicros = rates.saveMicros[params.contentType] ?? 0;
      if (
        listPriceMicros > 0 &&
        (params.contentType === "twitter" ||
          params.contentType === "twitterProfile")
      ) {
        // The content is fetched with the user's own X credentials.
        const credentialStatus = yield* readEffect(() =>
          this.deps.xCredentials.getCredentialStatus(params.userId),
        );
        if (credentialStatus.configured && credentialStatus.valid) {
          return { priceVersion, chargeMicros: rates.ownKeyMicros };
        }
      }

      return { priceVersion, chargeMicros: listPriceMicros };
    });
  }

  getMaxBillablePdfPages(
    userId: string,
  ): Effect.Effect<number | undefined, unknown> {
    if (this.deps.selfHosted) {
      return Effect.succeed(undefined);
    }
    return Effect.all([
      this.getTotalRemainingUsageBalanceMicros(userId),
      this.deps.storage.entitlements.readCatalog(userId),
    ]).pipe(
      Effect.map(([balanceMicros, { rates }]) => {
        const affordableBlocks = Math.floor(
          balanceMicros / rates.pdfBlockMicros,
        );
        return affordableBlocks * rates.pdfPages;
      }),
    );
  }

  async assertCanStartSaveStep(
    userId: string,
    requiredUsageMicros: number,
  ): Promise<void> {
    if (normalizeUsageMicros(requiredUsageMicros) === 0) {
      return;
    }

    const entitlementState =
      await this.deps.users.getEntitlementResolution(userId);
    if (entitlementState.status !== "ok") {
      throw new EntitlementsUnavailableError();
    }

    if (
      !hasSufficientUsageBalanceMicros(
        getTotalUsageBalanceMicros(entitlementState.entitlement),
        requiredUsageMicros,
      )
    ) {
      throw new SaveInsufficientCreditsError();
    }
  }

  // `allowPartial` is for work that has already been done (a finished
  // transcription): the remaining balance is taken instead of failing.
  async chargeUsageBalance(params: {
    userId: string;
    usageMicros: number;
    priceVersion?: string;
    action: string;
    details?: Record<string, unknown>;
    allowPartial?: boolean;
  }): Promise<void> {
    const usageMicros = normalizeUsageMicros(params.usageMicros);
    if (usageMicros <= 0) {
      return;
    }

    const result = await this.deps.users.consumeUsageBalanceAtomically({
      userId: params.userId,
      priceVersion: params.priceVersion,
      usageMicros,
      now: Date.now(),
    });
    if (result.success) {
      return;
    }

    if (result.reason !== "insufficient_usage_balance") {
      throw new EntitlementsUnavailableError();
    }

    const remainingUsageMicros = getTotalUsageBalanceMicros(
      result.remainingUsageBalance,
    );
    if (!params.allowPartial) {
      throw new SaveInsufficientCreditsError();
    }
    if (remainingUsageMicros > 0) {
      const partialDebit = await this.deps.users.consumeUsageBalanceAtomically({
        userId: params.userId,
        priceVersion: params.priceVersion,
        usageMicros: remainingUsageMicros,
        now: Date.now(),
      });
      if (!partialDebit.success) {
        if (partialDebit.reason === "insufficient_usage_balance") {
          throw new SaveInsufficientCreditsError();
        }
        throw new EntitlementsUnavailableError();
      }
    }
  }
}
