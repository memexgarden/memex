import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { ContentApiWorkflow } from "../../content-api/types";
import type {
  AvailablePlansOutput,
  BillingCatalogConfig,
  ReadPriceCatalog,
} from "../types";
import { MemexServicesError } from "../../memex-services/types";
import { buildAvailablePlans } from "../utils/billing-catalog";

type Dependencies = {
  catalog: BillingCatalogConfig;
  selfHosted: boolean;
  readCatalog: ReadPriceCatalog;
  getPriceSource: ContentApiWorkflow["getPriceSource"];
};

export class AvailablePlansLogic extends Logic<
  Dependencies,
  Record<string, never>
> {
  constructor(deps: Dependencies) {
    super({ deps, initialState: {} });
  }

  getAvailablePlans(
    userId?: string,
  ): Effect.Effect<AvailablePlansOutput, Error> {
    return Effect.gen({ self: this }, function* () {
      const { catalog, selfHosted, readCatalog, getPriceSource } = this.deps;
      const plans = {
        selfHosted,
        ...buildAvailablePlans(catalog, yield* readCatalog(userId)),
      };
      if (!selfHosted || !userId) return plans;
      const source = yield* getPriceSource().pipe(
        Effect.timeout("10 seconds"),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (source === undefined) return plans;
      if (!source) return { ...plans, managedPrices: null };
      return yield* source.read.pipe(
        Effect.timeout("10 seconds"),
        Effect.map((managedPrices) => ({
          ...plans,
          managedPrices,
          managedPriceSource: source.key,
        })),
        Effect.catch((error) => {
          const revoked =
            error instanceof MemexServicesError &&
            error.errorCode === "MEMEX_SERVICES_NOT_CONNECTED";
          return Effect.succeed({
            ...plans,
            managedPrices: null,
            managedPriceSource: revoked ? undefined : source.key,
          });
        }),
      );
    });
  }
}
