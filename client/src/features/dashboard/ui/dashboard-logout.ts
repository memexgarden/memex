import { Effect } from "effect";
import { buildAuthPath } from "@/features/auth/types";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { toastManager } from "@/features/core/ui/coss/toast";

const LOGOUT_FAILED_TOAST_ID = "dashboard-logout-failed";

/** Signs out. A failure is reported, and a message offers `retry`. */
export function logOutOfDashboard({
  bgModules,
  services,
  signal,
  retry,
}: Pick<ExtUIContextType, "bgModules" | "services"> & {
  signal: AbortSignal;
  retry: () => void;
}): Effect.Effect<void, unknown> {
  toastManager.close(LOGOUT_FAILED_TOAST_ID);
  // Signing out can unmount the dashboard. Only the web app owns the tab.
  const redirectAfterSignOut = services.runtimeConfig.isWebApp
    ? Effect.sync(() =>
        window.location.replace(buildAuthPath(window.location.search)),
      )
    : Effect.void;
  return Effect.tryPromise({
    try: () => bgModules.auth.signOut(),
    catch: (error) => error,
  }).pipe(
    Effect.andThen(redirectAfterSignOut),
    Effect.tapError((error) =>
      Effect.sync(() => {
        bgModules.errorHandling.events.emitDetached({
          type: "captureError",
          error,
          options: { context: "dashboard:logout", errorClass: "red" },
        });
        if (signal.aborted) return;
        toastManager.add({
          id: LOGOUT_FAILED_TOAST_ID,
          type: "error",
          title: "Could not log out",
          timeout: 0,
          actionProps: { children: "Retry", onClick: retry },
        });
        // A closed dashboard cannot run the retry.
        signal.addEventListener(
          "abort",
          () => toastManager.close(LOGOUT_FAILED_TOAST_ID),
          { once: true },
        );
      }),
    ),
    Effect.uninterruptible,
  );
}
