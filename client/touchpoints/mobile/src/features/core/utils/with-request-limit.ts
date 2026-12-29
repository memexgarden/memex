import { Effect } from "effect";

/**
 * Stops a request at the limit, also while its body arrives. The phone has no
 * limit of its own, so a server that does not answer keeps the caller waiting
 * forever.
 */
export function withRequestLimit<A>({
  timeoutMs,
  timeoutMessage,
  request,
}: {
  timeoutMs: number;
  timeoutMessage: string;
  request: (signal: AbortSignal) => Effect.Effect<A, unknown>;
}): Effect.Effect<A, unknown> {
  // The own signal of an attempt ends with the headers, before the body.
  return Effect.abortSignal.pipe(
    Effect.flatMap(request),
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.fail(new Error(timeoutMessage)),
    }),
  );
}

export const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.tryPromise({ try: run, catch: (error) => error });
