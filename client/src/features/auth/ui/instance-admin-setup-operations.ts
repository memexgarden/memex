import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { waitForAbort } from "@/features/core/utils/cache-read";
import { formatAuthError } from "@/features/auth/utils/auth-form-errors";
import type { AuthPageProps } from "@/features/auth/ui";
import type {
  AuthPageLogicDependencies,
  AuthPageLogicState,
} from "./logic-types";

/** Creates the first admin account of a self-hosted instance from the sign-in page. */
export function createInstanceAdminSetup({
  service,
  publicOrigin,
  getSignal,
  reportError,
}: {
  service: {
    setupState(
      publicOrigin: string,
    ): Effect.Effect<{ needsAdmin: boolean; signUpOpen: boolean }, unknown>;
    createSetupAdmin(params: {
      publicOrigin: string;
      email: string;
      password: string;
    }): Effect.Effect<void, unknown>;
  };
  publicOrigin: string;
  getSignal: () => AbortSignal;
  reportError: (error: unknown, context: string) => void;
}): NonNullable<AuthPageProps["instanceAdminSetup"]> & {
  readSignUpClosed(): Effect.Effect<boolean, unknown>;
} {
  let signUpClosed: boolean | undefined;
  const readState = () =>
    Effect.suspend(() => {
      const signal = getSignal();
      if (signal.aborted) return Effect.fail(signal.reason);
      const aborted = waitForAbort(signal).pipe(
        Effect.andThen(Effect.failSync(() => signal.reason)),
      );
      return Effect.raceFirst(
        service.setupState(publicOrigin).pipe(
          Effect.map(({ needsAdmin, signUpOpen }) => {
            signUpClosed = !signUpOpen;
            return { needsAdmin, signUpOpen };
          }),
        ),
        aborted,
      ).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (!signal.aborted) {
              signUpClosed = undefined;
              reportError(error, "Load instance setup state");
            }
          }),
        ),
      );
    });
  return {
    readState,
    readSignUpClosed: () =>
      signUpClosed !== undefined
        ? Effect.succeed(signUpClosed)
        : readState().pipe(Effect.map(({ signUpOpen }) => !signUpOpen)),
    createAdmin: async (email, password) => {
      try {
        await runBoundaryEffect(
          service.createSetupAdmin({ publicOrigin, email, password }),
        );
      } catch (error) {
        reportError(error, "Create instance admin account");
        throw error;
      }
    },
  };
}

/** Applies self-hosted setup and sign-up state; returns true when first-admin creation takes over. */
export function loadInstanceAdminSetupEffect({
  instanceAdminSetup,
  isRecoveryMode,
  setState,
}: {
  instanceAdminSetup: AuthPageLogicDependencies["instanceAdminSetup"];
  isRecoveryMode: boolean;
  setState: (updates: Partial<AuthPageLogicState>) => void;
}): Effect.Effect<boolean, Error> {
  if (!instanceAdminSetup) return Effect.succeed(false);
  return Effect.gen(function* () {
    const setup = yield* instanceAdminSetup.readState().pipe(
      Effect.catch((error) => {
        setState({ isSignUpClosed: null });
        if (isRecoveryMode) return Effect.succeed(null);
        const message = formatAuthError(error);
        setState({ error: message, preflightStage: "ready" });
        return Effect.fail(new Error(message));
      }),
    );
    if (setup && !isRecoveryMode && setup.needsAdmin) {
      setState({
        mode: "create-admin",
        isEmailFormOpen: true,
        preflightStage: "ready",
      });
      return true;
    }
    if (setup) {
      setState(
        !setup.signUpOpen && !isRecoveryMode
          ? { isSignUpClosed: true, mode: "login" }
          : { isSignUpClosed: !setup.signUpOpen },
      );
    }
    return false;
  });
}
