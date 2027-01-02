import { Effect } from "effect";
import type { AuthOperationContext } from "./operation-context";
import { isMissingSession } from "./memex-auth-response";
import { withAuthTimeoutEffect } from "./with-auth-timeout";

const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/**
 * In the phone app, a page that lost its session takes the one that the app
 * stores. Only the auth server ends that session: its refusal shows the
 * sign-in. Any other failure fails here, because the person may be signed in.
 */
export function restoreNativeSession({
  auth,
  nativeStoredSession,
}: Pick<AuthOperationContext, "auth" | "nativeStoredSession">): Effect.Effect<
  void,
  unknown
> {
  if (!nativeStoredSession) return Effect.void;
  return Effect.gen(function* () {
    if (yield* call(() => auth.getCurrentUser())) return;
    const stored = withAuthTimeoutEffect(
      nativeStoredSession.getSession(),
      "Phone app session read",
    );
    yield* auth.restoreStoredSession(stored);
  }).pipe(Effect.catchIf(isMissingSession, () => Effect.void));
}
