import { Deferred, Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { publishedPrices } from "@app/common/features/core/utils/billing/memex-services-prices";
import type { MemexPrices } from "@app/common/features/memex-services/types";
import type { MemexPricesServiceInterface } from "../types";

const FETCH_TIMEOUT_MS = 10_000;

type Dependencies = {
  /** Null on memex.garden, which answers with its own prices. */
  memexGarden: MemexPricesServiceInterface | null;
  readCatalog: import("../../entitlements/types").ReadPriceCatalog;
};

/** The prices of memex.garden's services, as memex.garden publishes them. */
export class MemexPricesLogic extends Logic<
  Dependencies,
  Record<string, never>
> {
  // Share the remote service's public estimates briefly across page views.
  private remote?: { prices: MemexPrices; expires: number };
  private pending: Deferred.Deferred<MemexPrices, Error> | null = null;

  constructor(deps: Dependencies) {
    super({ deps, initialState: {} });
  }

  read(userId?: string): Effect.Effect<MemexPrices, Error> {
    const { readCatalog, memexGarden } = this.deps;
    return readCatalog(userId).pipe(
      Effect.flatMap((catalog) => {
        const local = publishedPrices(catalog);
        if (!memexGarden) return Effect.succeed(local);
        // The instance prices local work. Remote fetches and model calls are
        // billed by the connected Memex service at its published rates.
        return this.readBase(memexGarden).pipe(
          Effect.map((remote) => ({
            ...local,
            selfHosted: true,
            contentFetchMicros: remote.contentFetchMicros,
            aiSearch: remote.aiSearch,
          })),
        );
      }),
    );
  }

  private readBase(
    memexGarden: MemexPricesServiceInterface,
  ): Effect.Effect<MemexPrices, Error> {
    return Effect.suspend(() => {
      if (this.remote && this.remote.expires > Date.now())
        return Effect.succeed(this.remote.prices);
      if (this.pending) {
        return Deferred.await(this.pending);
      }
      const deferred = Deferred.makeUnsafe<MemexPrices, Error>();
      this.pending = deferred;
      // One request for all callers: a caller's abort must not fail the others.
      const load = memexGarden.fetchPrices().pipe(
        Effect.timeoutOrElse({
          duration: FETCH_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(
              new Error("memex.garden timed out answering the prices request"),
            ),
        }),
        Effect.tap((prices) =>
          Effect.sync(() => {
            this.remote = { prices, expires: Date.now() + 30_000 };
          }),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (this.pending === deferred) {
              this.pending = null;
            }
          }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
        ),
      );
      return Effect.forkDetach(load).pipe(
        Effect.andThen(Deferred.await(deferred)),
      );
    });
  }
}
