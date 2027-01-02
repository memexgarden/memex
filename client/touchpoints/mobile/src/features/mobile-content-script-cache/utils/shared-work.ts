import { Effect, Fiber } from "effect";

export type SharedDownloads = Map<string, Fiber.Fiber<void, unknown>>;

/**
 * Callers of one key wait for one run of `work`. The run is detached, so a
 * caller that stops waiting does not cancel it for the others.
 */
export function joinDownload(
  downloads: SharedDownloads,
  key: string,
  work: Effect.Effect<void, unknown>,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const running = downloads.get(key);
    if (running) return yield* Fiber.join(running);

    const download = yield* Effect.forkDetach(work, { startImmediately: true });
    downloads.set(key, download);
    download.addObserver(() => {
      downloads.delete(key);
    });
    return yield* Fiber.join(download);
  });
}

/**
 * As `Promise.all`: the first failure is returned at once and the other work
 * still runs to its end.
 */
export function allKeepRunning(
  work: Effect.Effect<void, unknown>[],
): Effect.Effect<void, unknown> {
  return Effect.forEach(work, (one) =>
    Effect.forkDetach(one, { startImmediately: true }),
  ).pipe(
    Effect.flatMap((fibers) =>
      Effect.forEach(fibers, Fiber.join, {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
  );
}
