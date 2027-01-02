import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { FeatureSettingsReader } from "@/features/self-hosting/types";

function shouldShowBackupReminder(
  state: FeatureSettingsReader["state"],
  publicOrigin: string,
): boolean {
  // A failed read leaves the last cached value in place, so avoid a false alarm.
  if (state.backupsLoadErrorByOrigin[publicOrigin]) return false;
  const settings = state.backupsByOrigin[publicOrigin]?.settings;
  return settings != null && settings.editable && settings.mode === "off";
}

/** Keeps SettingsLogic's backup reminder synced with a read from this visit. */
export function createBackupReminderTracker(options: {
  features?: FeatureSettingsReader;
  getSignal: () => AbortSignal;
  getOrigin: () => string | undefined;
  isAdmin: () => boolean;
  isShown: () => boolean;
  setShown: (shown: boolean) => void;
}) {
  let heldOrigin: string | null = null;
  let loadedOrigin: string | null = null;
  let releaseHold: (() => void) | null = null;
  let readToken = 0;

  const release = (): void => {
    readToken += 1;
    releaseHold?.();
    releaseHold = null;
    heldOrigin = null;
    loadedOrigin = null;
  };

  const sync = (): void => {
    const { features } = options;
    const origin = options.getOrigin();
    if (
      options.getSignal().aborted ||
      !features ||
      !origin ||
      !options.isAdmin()
    ) {
      release();
      if (options.isShown()) options.setShown(false);
      return;
    }
    if (heldOrigin !== origin) {
      release();
      heldOrigin = origin;
      releaseHold = features.holdBackups(origin);
      const token = readToken;
      void runBoundaryEffect(
        Effect.tryPromise({
          try: () => features.refreshBackups(origin),
          catch: () => undefined,
        }).pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.sync(() => {
              if (
                options.getSignal().aborted ||
                token !== readToken ||
                heldOrigin !== origin
              ) {
                return;
              }
              if (
                !features.state.backupsLoadErrorByOrigin[origin] &&
                features.state.backupsByOrigin[origin] != null
              ) {
                loadedOrigin = origin;
              }
              sync();
            }),
          ),
        ),
      );
    }
    const next =
      loadedOrigin === origin &&
      shouldShowBackupReminder(features.state, origin);
    if (options.isShown() !== next) options.setShown(next);
  };

  return { release, sync };
}
