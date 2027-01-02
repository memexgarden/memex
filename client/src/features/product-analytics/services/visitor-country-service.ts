import { Effect } from "effect";
import type { VisitorCountryServiceInterface } from "./types";

const REQUEST_TIMEOUT_MS = 3_000;

/** Asks Cloudflare, which serves hosted Memex, from which country this visit comes. */
export class VisitorCountryService implements VisitorCountryServiceInterface {
  constructor(private readonly deps: { fetch: typeof fetch }) {}

  read(): Effect.Effect<string | null> {
    return Effect.suspend(() => {
      // The browser stops the request with it, also while the answer arrives.
      const request = new AbortController();
      return Effect.gen({ self: this }, function* () {
        const response = yield* Effect.tryPromise(() =>
          this.deps.fetch("/cdn-cgi/trace", { signal: request.signal }),
        );
        if (!response.ok) return null;
        const text = yield* Effect.tryPromise(() => response.text());
        return /^loc=(?!XX)([A-Z]{2})$/m.exec(text)?.[1] ?? null;
      }).pipe(Effect.ensuring(Effect.sync(() => request.abort())));
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT_MS,
        orElse: () => Effect.succeed(null),
      }),
      Effect.catch(() => Effect.succeed(null)),
    );
  }
}
