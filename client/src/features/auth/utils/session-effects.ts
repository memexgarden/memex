import { Effect } from "effect";

/** The stores of a page answer at once, those of the extension later. */
export const call = <A>(work: (signal: AbortSignal) => A | Promise<A>) =>
  Effect.tryPromise({
    try: async (signal) => work(signal),
    catch: (error) => error,
  });

export const attempt = <A>(work: () => A) =>
  Effect.try({ try: work, catch: (error) => error });
