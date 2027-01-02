import { Effect } from "effect";
import type { MemexAuthSessionClient } from "@/features/auth/types";
import type { ErrorHandlingServiceInterface } from "@/features/error-handling/services/types";
import {
  MEMEX_COMPATIBILITY_STORAGE_KEY,
  type CompatibilityStore,
  type MemexBackendProfile,
} from "@/features/self-hosting/utils/profiles";
import type { AdminUpdateServiceInterface } from "../../services/types";
import { attempt } from "../attempt";
import { readExtensionStorage } from "../extension-storage";

export type MemexServerUpdateStatus = {
  /** The active server needs an update before this extension works with it. */
  required: boolean;
  /** Whether the signed-in user is an instance admin; null when not asked. */
  isAdmin: boolean | null;
  /** Whether the extension has a session; null when not asked. */
  signedIn: boolean | null;
};

type Dependencies = {
  /** The server that this worker runs on until its reload. */
  profileId: string;
  /** The session client of that server. */
  auth: Pick<MemexAuthSessionClient, "getSession">;
  adminUpdate: Pick<AdminUpdateServiceInterface, "status">;
  getActiveProfile: () => Effect.Effect<MemexBackendProfile, unknown>;
  openTab: (url: string) => Effect.Effect<void, unknown>;
};

/**
 * Does nothing: the extension no longer follows an update by itself, and the
 * notice reports its own failures. The service worker still calls this.
 */
export function setServerUpdateErrorHandling(
  _errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">,
): void {}

function isServerUpdateRequired(
  profile: MemexBackendProfile,
): Effect.Effect<boolean, unknown> {
  if (profile.kind !== "self-hosted") return Effect.succeed(false);
  return readExtensionStorage<CompatibilityStore>(
    MEMEX_COMPATIBILITY_STORAGE_KEY,
  ).pipe(
    Effect.map((entries) => {
      const stored = entries?.[profile.id];
      return (
        stored?.blocked === true && stored.status === "server_update_required"
      );
    }),
  );
}

/** Tells who can update the active server, which its admin settings page does. */
export function createServerUpdateRuntime({
  profileId,
  auth,
  adminUpdate,
  getActiveProfile,
  openTab,
}: Dependencies) {
  /**
   * Null after another server became active, until the reload. The session of
   * this worker must not go to that server.
   */
  const getRunningProfile = getActiveProfile().pipe(
    Effect.map((profile) => (profile.id === profileId ? profile : null)),
  );
  return {
    status: (): Effect.Effect<MemexServerUpdateStatus, unknown> =>
      Effect.gen(function* () {
        const profile = yield* getRunningProfile;
        if (!profile || !(yield* isServerUpdateRequired(profile))) {
          return { required: false, isAdmin: null, signedIn: null };
        }
        const required = true;
        const session = yield* attempt(() => auth.getSession());
        if (!session) return { required, isAdmin: false, signedIn: false };
        const status = yield* adminUpdate.status({
          publicOrigin: profile.discovery.publicOrigin,
          accessToken: session.access_token,
        });
        return { required, isAdmin: status != null, signedIn: true };
      }),

    openAdminPage: (): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        const profile = yield* getRunningProfile;
        if (!profile) {
          return yield* Effect.fail(
            new Error("Memex is changing to another server. Try again."),
          );
        }
        yield* openTab(profile.discovery.serverUpdateUrl);
      }),
  };
}
