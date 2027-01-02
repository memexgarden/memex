import { Effect, Result } from "effect";
import type { UserDoc } from "@app/common/features/users/types";
import { resolvePostAuthUser } from "@/features/auth/utils/post-auth-routing";
import type { WebAppInnerLogicInputs } from "./web-app-inner-logic";

const MISSING_DASHBOARD_USER_RECOVERY_ATTEMPTS = 20;
const MISSING_DASHBOARD_USER_RECOVERY_DELAY_MS = 500;

const attempt = <Value>(run: () => Promise<Value>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

/** The app has a session, but no profile, and the page waits for the profile. */
export function isMissingUserProfile({
  auth,
  hasAuthSession,
  loadState,
  skipAuthBootGate,
  user,
}: WebAppInnerLogicInputs): boolean {
  return (
    skipAuthBootGate !== true &&
    loadState === "success" &&
    hasAuthSession === true &&
    user == null &&
    typeof auth.getCurrentUser === "function"
  );
}

/**
 * Waits for the profile of a signed-in user and completes the sign-in with it.
 * Fails when the profile does not appear. It never signs out: the auth service
 * ends a session that the server no longer knows, and the page then forgets it.
 */
export function recoverMissingUserProfile({
  auth,
  globalLogic,
}: Pick<WebAppInnerLogicInputs, "auth" | "globalLogic">): Effect.Effect<
  void,
  unknown
> {
  const readAccount = Effect.gen(function* () {
    const user = yield* attempt(() => resolvePostAuthUser({ auth }));
    const isSignedIn =
      user != null ||
      (yield* attempt(() =>
        auth.getCurrentAuthUser({ rejectUnknown: true }),
      )) != null;
    return { user, isSignedIn };
  });

  return Effect.gen(function* () {
    let account = yield* Effect.result(readAccount);
    for (
      let attempts = 1;
      attempts < MISSING_DASHBOARD_USER_RECOVERY_ATTEMPTS &&
      (Result.isFailure(account) ||
        (account.success.user == null && account.success.isSignedIn));
      attempts += 1
    ) {
      yield* Effect.sleep(MISSING_DASHBOARD_USER_RECOVERY_DELAY_MS);
      account = yield* Effect.result(readAccount);
    }
    if (Result.isFailure(account)) {
      return yield* Effect.fail(account.failure);
    }

    const { user, isSignedIn } = account.success;
    if (user) {
      return yield* Effect.try({
        try: () =>
          globalLogic.completeWebsiteAuthentication(
            user as UserDoc,
            user.entitlements ?? null,
          ),
        catch: (error) => error,
      });
    }
    if (isSignedIn) {
      return yield* Effect.fail(
        new Error("The signed-in account has no user profile"),
      );
    }
    globalLogic.clearWebsiteAuthentication();
  });
}

type AccountAccess = Pick<
  WebAppInnerLogicInputs,
  "auth" | "bgModules" | "globalLogic"
>;

const reportFailure =
  ({ errorHandling }: AccountAccess["bgModules"], context: string) =>
  (error: unknown): Effect.Effect<void> =>
    Effect.sync(() =>
      errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: { context: `web-app:${context}`, errorClass: "red" },
      }),
    );

/** Loads the app again when it could not read whether there is a session. */
export function readUnknownSession({
  bgModules,
  globalLogic,
}: AccountAccess): Effect.Effect<void, unknown> {
  return attempt(() => globalLogic.refreshGlobalState({ force: true })).pipe(
    Effect.tapError(reportFailure(bgModules, "readUnknownSession")),
  );
}

/** Signs out an account that the person cannot reach. It finishes after the page closes. */
export function signOutUnreachableAccount({
  auth,
  bgModules,
  globalLogic,
}: AccountAccess): Effect.Effect<void, unknown> {
  return attempt(() => auth.signOut()).pipe(
    Effect.andThen(Effect.sync(() => globalLogic.clearWebsiteAuthentication())),
    Effect.tapError(reportFailure(bgModules, "signOutUnreachableAccount")),
    Effect.uninterruptible,
  );
}
