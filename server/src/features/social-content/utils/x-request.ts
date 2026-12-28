import { Effect, Exit } from "effect";
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import { attempt, attemptSync } from "../../core/utils/attempt";
import { asRecord } from "./payload-helpers";
import { X_API_BASE_URL } from "./x-api";

/** Sign when the Effect starts. Credentials stay on X even if it redirects. */
export function requestXJson(
  transport: typeof fetch,
  prepare: () => { url: URL; init: RequestInit },
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (owner) =>
      Effect.gen(function* () {
        const { url, init } = yield* attemptSync(prepare);
        if (url.origin !== X_API_BASE_URL)
          return yield* Effect.fail(new Error("Invalid X API origin"));
        const response = yield* attempt((signal) =>
          transport(url, {
            ...init,
            signal: combineSignals(signal, owner.signal),
            redirect: "error",
          }),
        );
        const body = yield* attempt(() => response.json()).pipe(
          Effect.catch(() => Effect.succeed(null)),
        );
        return { response, payload: asRecord(body) };
      }),
    (owner, exit) =>
      Effect.sync(() => {
        if (Exit.isFailure(exit)) owner.abort();
      }),
  );
}
