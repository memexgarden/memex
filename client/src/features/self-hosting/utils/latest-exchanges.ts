import { Deferred, Effect } from "effect";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";

export type Exchange<Result> = {
  signal: AbortSignal;
  /** Gives the page the result of this exchange, or of the one that replaced it. */
  settle: (
    exchange: Effect.Effect<Result, unknown>,
  ) => Effect.Effect<Result, unknown>;
};

/**
 * Keeps the newest exchange of each origin. All tabs of a server share one
 * session, so a sign-in in one tab can make each of them send a code. The tab
 * that loses is as connected as the tab that wins.
 */
export class LatestExchanges<Result> {
  private readonly latest = new Map<
    string,
    { request: LatestRequest; result: Deferred.Deferred<Result, unknown> }
  >();

  constructor(private readonly ownerSignal: () => AbortSignal) {}

  /** Cancels the earlier exchange of this origin. */
  start(origin: string): Exchange<Result> {
    const request =
      this.latest.get(origin)?.request ?? new LatestRequest(this.ownerSignal);
    const result = Deferred.makeUnsafe<Result, unknown>();
    this.latest.set(origin, { request, result });
    const signal = request.start();
    return {
      signal,
      settle: (exchange) =>
        exchange.pipe(
          Effect.catch((error) => {
            const newest = this.latest.get(origin)?.result;
            return newest && newest !== result && !this.ownerSignal().aborted
              ? Deferred.await(newest)
              : Effect.fail(error);
          }),
          Effect.onExit((exit) => Deferred.done(result, exit)),
        ),
    };
  }
}
