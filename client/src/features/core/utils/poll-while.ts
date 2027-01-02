import { Effect } from "effect";

const POLL_MS = 50;

/** Waits while the check holds, at most the given time. */
export const pollWhile = (
  check: () => boolean,
  maxWaitMs: number,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const deadline = Date.now() + maxWaitMs;
    while (check() && Date.now() < deadline) {
      yield* Effect.sleep(POLL_MS);
    }
  });
