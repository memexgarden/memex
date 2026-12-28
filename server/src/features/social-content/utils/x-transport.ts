import { Effect, Exit } from "effect";
const RATE_LIMIT_RETRY_DELAY_MS = 2_000;
const RATE_LIMIT_MAX_ATTEMPTS = 2;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export function withRequestTimeoutEffect<A>(
  requestTimeoutMs: number | undefined,
  timeoutErrorMessage: (timeoutMs: number) => string,
  run: (signal: AbortSignal) => Effect.Effect<A, unknown>,
): Effect.Effect<A, unknown> {
  const timeoutMs = requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      let timedOut = false;
      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(timeoutErrorMessage(timeoutMs)));
      }, timeoutMs);
      return {
        controller,
        isTimedOut: () => timedOut,
        cleanup: () => clearTimeout(timeoutHandle),
      };
    }),
    (request) =>
      run(request.controller.signal).pipe(
        Effect.mapError((error) =>
          request.isTimedOut()
            ? new Error(timeoutErrorMessage(timeoutMs))
            : error,
        ),
      ),
    (request, exit) =>
      Effect.sync(() => {
        request.cleanup();
        if (Exit.isFailure(exit) && !request.controller.signal.aborted) {
          request.controller.abort(
            new DOMException("Twitter API request aborted", "AbortError"),
          );
        }
      }),
  );
}

export function fetchTextWithRateLimitRetryEffect(
  transport: typeof fetch,
  requestTimeoutMs: number | undefined,
  params: {
    url: string;
    options: Omit<RequestInit, "signal">;
    timeoutErrorMessage: (timeoutMs: number) => string;
  },
): Effect.Effect<{ response: Response; responseText: string }, unknown> {
  return Effect.gen(function* () {
    for (let attempt = 1; attempt <= RATE_LIMIT_MAX_ATTEMPTS; attempt++) {
      // Each attempt releases its timeout handle before waiting for retry backoff.
      const result = yield* withRequestTimeoutEffect(
        requestTimeoutMs,
        params.timeoutErrorMessage,
        (signal) =>
          Effect.gen(function* () {
            const response = yield* Effect.tryPromise({
              try: () =>
                transport(params.url, {
                  ...params.options,
                  redirect: "error",
                  signal,
                }),
              catch: (error) => error,
            });
            const responseText = yield* Effect.tryPromise({
              try: () => response.text(),
              catch: (error) => error,
            });
            return { response, responseText };
          }),
      );
      if (result.response.status === 429 && attempt < RATE_LIMIT_MAX_ATTEMPTS) {
        yield* Effect.sleep(RATE_LIMIT_RETRY_DELAY_MS);
        continue;
      }
      return result;
    }
    return yield* Effect.fail(
      new Error("Twitter RapidAPI request retry loop exhausted"),
    );
  });
}
