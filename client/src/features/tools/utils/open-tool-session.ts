import { Effect } from "effect";
import type { ToolWebPlatform } from "../types";

export type ToolSession = {
  bgModules: ToolWebPlatform["bgModules"];
  userId: string | undefined;
};

/** Starts the web platform for a tool, with an anonymous user when nobody is signed in. */
export function openToolSession(
  loadWebPlatform: () => Promise<ToolWebPlatform>,
): Effect.Effect<ToolSession, unknown> {
  return Effect.gen(function* () {
    const { bgModules } = yield* Effect.tryPromise({
      try: loadWebPlatform,
      catch: (error) => error,
    });
    const user = yield* Effect.tryPromise({
      try: () => bgModules.auth.ensureAnonymousUser(),
      catch: (error) => error,
    });
    return { bgModules, userId: user?.id };
  });
}

/**
 * Reports a failure of the work. The background sends that report, so a session
 * that does not open goes to `onSessionFailure` instead.
 */
export function runInToolSession({
  loadWebPlatform,
  failureContext,
  onSessionFailure,
  work,
}: {
  loadWebPlatform: () => Promise<ToolWebPlatform>;
  failureContext: string;
  onSessionFailure?: (error: unknown) => void;
  work: (session: ToolSession) => Effect.Effect<void, unknown>;
}): Effect.Effect<void, unknown> {
  const opened = openToolSession(loadWebPlatform).pipe(
    Effect.tapError((error) => Effect.sync(() => onSessionFailure?.(error))),
  );
  return Effect.flatMap(opened, (session) =>
    work(session).pipe(
      Effect.tapError((error) =>
        Effect.sync(() =>
          session.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: { context: failureContext, errorClass: "yellow" },
          }),
        ),
      ),
    ),
  );
}
