import { Cause, Effect, Exit, Result } from "effect";
import {
  InitializationCancelledError,
  type LogicPluginLifecycle,
} from "@app/common/features/core/logic/logic";

export interface SiteLogicLifecycleDeps {
  /** The site logic that is there now, also after a late load. */
  getLogics(): LogicPluginLifecycle[];
  /**
   * Site logic that loads after the other logic started. `initialize` does not
   * wait for it, so a failure goes to `onError`.
   */
  lateLogic?: {
    load(): Promise<LogicPluginLifecycle | LogicPluginLifecycle[] | undefined>;
    onError(error: unknown): void;
  };
}

function stopSiteLogics(logics: Set<LogicPluginLifecycle>) {
  return Effect.gen(function* () {
    const results = yield* Effect.forEach(
      logics,
      (logic) =>
        Effect.result(
          Effect.tryPromise({
            try: () => logic.cleanup(),
            catch: (error) => error,
          }),
        ),
      { concurrency: "unbounded" },
    );
    const errors = results
      .filter(Result.isFailure)
      .map((result) => result.failure);
    if (errors.length === 1) return yield* Effect.fail(errors[0]);
    if (errors.length > 1) {
      return yield* Effect.fail(
        new AggregateError(errors, "Failed to stop the site logic"),
      );
    }
  });
}

export function startSiteLogicRun(
  deps: SiteLogicLifecycleDeps,
  previousStop: Promise<void>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const logics = new Set<LogicPluginLifecycle>();
  // A restart waits for the previous cleanup. Only its caller receives its errors.
  const ready = previousStop.catch(() => undefined);
  const start = (logic: LogicPluginLifecycle) =>
    Effect.suspend(() => {
      if (signal.aborted || logics.has(logic)) return Effect.void;
      logics.add(logic);
      return Effect.tryPromise({
        try: () => logic.initialize(),
        catch: (error) => error,
      }).pipe(
        Effect.catchIf(
          (error) => error instanceof InitializationCancelledError,
          () => Effect.void,
        ),
      );
    });

  const startup = Effect.gen(function* () {
    yield* Effect.promise(() => ready);
    if (signal.aborted) return;
    const { lateLogic } = deps;
    if (lateLogic) {
      const reportFailure = (exit: Exit.Exit<void, unknown>) => {
        if (!signal.aborted && Exit.isFailure(exit)) {
          lateLogic.onError(Cause.squash(exit.cause));
        }
      };
      const late = Effect.gen(function* () {
        const loaded = yield* Effect.tryPromise({
          try: () => lateLogic.load(),
          catch: (error) => error,
        });
        // One failed start neither stops nor hides the others.
        yield* Effect.forEach(
          loaded ? [loaded].flat() : [],
          (logic) => Effect.map(Effect.exit(start(logic)), reportFailure),
          { concurrency: "unbounded", discard: true },
        );
      });
      void Effect.runPromiseExit(late, { signal }).then(reportFailure);
    }
    yield* Effect.forEach(deps.getLogics(), start, {
      concurrency: "unbounded",
      discard: true,
    });
  });
  const initialized = Effect.runPromiseExit(startup, { signal }).then(
    (exit) => {
      if (!signal.aborted && Exit.isFailure(exit))
        throw Cause.squash(exit.cause);
    },
  );

  return {
    initialized,
    cleanup() {
      controller.abort();
      return logics.size ? Effect.runPromise(stopSiteLogics(logics)) : ready;
    },
  };
}
