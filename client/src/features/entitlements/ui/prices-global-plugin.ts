import { Effect } from "effect";
import type { TaskState } from "@app/common/features/core/logic/logic";
import { LogicPlugin } from "@app/common/features/core/logic/logic-plugin";
import { publishedPrices } from "@app/common/features/core/utils/billing/memex-services-prices";
import type { DisplayPrices } from "../types";
import { CachedLoad } from "@/features/core/logic/cached-load";
import { createReader } from "@/features/core/logic/global-reader";
import { getApiUrl } from "@/features/core/utils/api-url";
import type { App } from "@/features/core/types";

type Background = NonNullable<App["api"]["background"]>;
type PriceDeps = {
  api: {
    background: {
      entitlements: Pick<Background["entitlements"], "getAvailablePlans">;
      errorHandling: Background["errorHandling"];
    } | null;
  };
  services: {
    adminUpdate: Pick<App["services"]["adminUpdate"], "getPrices">;
    logger: Pick<App["services"]["logger"], "error">;
  };
};

type Key = "public" | "account";
type Scope = Key | "purchase";

function priceKey(scope: Scope): Key {
  return scope === "purchase" ? "account" : scope;
}
type State = {
  values: Partial<Record<Key, DisplayPrices>>;
  publicState: TaskState;
  publicError: string | null;
  accountState: TaskState;
  accountError: string | null;
};
function emptyPrices(): State {
  return {
    values: {},
    publicState: "pristine",
    publicError: null,
    accountState: "pristine",
    accountError: null,
  };
}
export class PricesGlobalPlugin extends LogicPlugin<PriceDeps, State> {
  constructor(deps: PriceDeps) {
    super({
      deps,
      initialState: emptyPrices(),
    });
  }
  readonly reader = createReader(this, {
    hold: (scope: Scope) => this.loads[priceKey(scope)].hold(priceKey(scope)),
    ensure: (scope: Scope) =>
      scope === "purchase"
        ? this.loads.account.refresh("account")
        : this.loads[scope].ensure(scope),
    refresh: (scope: Scope) =>
      this.loads[priceKey(scope)].refresh(priceKey(scope)),
  });
  // A new purchase must re-read the quote even while the account page stays open.
  private readonly loads = {
    public: this.createLoad("public"),
    account: this.createLoad("account"),
  };
  private createLoad(task: Key) {
    return new CachedLoad<Key, DisplayPrices>({
      signal: () => this.signal,
      runEffect: (work) => this.executeTask(task, work),
      fetch: (scope) =>
        this.read(scope).pipe(
          Effect.tapError((error) => this.report(error, scope)),
        ),
      store: (scope, prices) =>
        this.setState({ values: { ...this.state.values, [scope]: prices } }),
    });
  }
  reset() {
    for (const load of Object.values(this.loads)) load.reset();
    this.setState(emptyPrices());
  }
  private report(error: unknown, scope: Key | "managed") {
    return Effect.sync(() => {
      const context = "prices-global-plugin:" + scope;
      const errors = this.deps.api.background?.errorHandling;
      if (errors)
        errors.events.emitDetached({
          type: "captureError",
          error,
          options: { context, errorClass: "yellow" },
        });
      else if (scope === "managed")
        this.deps.services.logger.error("Could not load managed prices");
      else if (scope === "account")
        this.deps.services.logger.error("Could not load account prices");
      else this.deps.services.logger.error("Could not load public prices");
    });
  }
  private read(scope: Key): Effect.Effect<DisplayPrices, unknown> {
    const account = this.deps.api.background?.entitlements;
    const publicPrices = () =>
      this.deps.services.adminUpdate.getPrices(getApiUrl());
    if (scope === "public" || !account) return publicPrices();
    return Effect.gen({ self: this }, function* () {
      const { catalog, selfHosted, managedPrices, managedPriceSource } =
        yield* Effect.tryPromise(() => account.getAvailablePlans());
      if (!catalog)
        return yield* Effect.fail(new Error("Missing price catalog"));
      const prices = publishedPrices(catalog);
      if (!selfHosted) return prices;
      // Fetch and search are billed by the connected service, even on a private instance.
      if (managedPrices === null) {
        yield* this.report(
          new Error("Connected prices unavailable"),
          "managed",
        );
      }
      const managed =
        managedPrices === undefined
          ? yield* Effect.catch(publicPrices(), (error) =>
              this.report(error, "managed").pipe(Effect.as(null)),
            )
          : managedPrices;
      const previous = this.state.values.account;
      // An unknown or replaced connection cannot use a previous payer's quote.
      const sameSource =
        previous?.selfHosted &&
        (managedPrices === undefined
          ? previous.managedPriceSource === undefined
          : !!managedPriceSource &&
            previous.managedPriceSource === managedPriceSource);
      const connected = managed ?? (sameSource ? previous : undefined);
      return {
        ...prices,
        selfHosted,
        managedPriceSource,
        contentFetchMicros: connected?.contentFetchMicros ?? {},
        aiSearch: connected?.aiSearch,
        managedStale: !managed && !!connected?.aiSearch,
      };
    });
  }
}
