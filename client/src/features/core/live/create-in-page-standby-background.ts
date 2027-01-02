import { Effect } from "effect";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import type { CoreBackgroundModules } from "@/features/core/live/background-worker/types";
import type { GlobalUIUnsavedAnnotationSavesStorage } from "@/features/global-ui-state/storage/types";
import { InPageStandbyBackgroundLogic } from "@/features/in-page-ui/logic/in-page-standby-background-logic";
import { AUTO_MODE_STORAGE_KEY } from "@/features/in-page-ui/storage/auto-mode-storage";
import { backfillSettings } from "@/features/settings/utils/settings-backfill";

export function createInPageStandbyBackground(
  { services }: Pick<BackgroundModuleDeps, "services">,
  {
    auth,
    globalUI,
    pageInteractions,
    settings,
  }: Pick<
    CoreBackgroundModules,
    "auth" | "globalUI" | "pageInteractions" | "settings"
  >,
) {
  return new InPageStandbyBackgroundLogic({
    runtimeConfig: services.runtimeConfig,
    readCurrentUser: () => auth.getCurrentUser(false, { refreshIfStale: true }),
    readSessionUser: () => services.auth.getCurrentUser(),
    readPersonalPageStatus: (params) =>
      pageInteractions.getPersonalPageStatus(params),
    completeSettings: backfillSettings,
    readThemePreference: () => settings.getLocalSetting("ui-theme"),
    isPermissionRequestPending: async () =>
      (await services.localStorage.getItem<string>(AUTO_MODE_STORAGE_KEY)) ===
      "true",
    readUnsavedNotes: () =>
      Effect.tryPromise({
        try: () =>
          globalUI.remoteInterface.getUnsavedAnnotationSaves() as Promise<GlobalUIUnsavedAnnotationSavesStorage | null>,
        catch: (error) => error,
      }).pipe(
        Effect.map((stored) =>
          (stored?.entries ?? []).filter(
            (entry) => entry.matchedServerUpdatedAt === undefined,
          ),
        ),
      ),
    // The web app has these modules too, and never asks.
    isMemexOrigin: async (url) => {
      const { isConfiguredExternalOrigin } =
        await import("@/features/self-hosting/utils/extension/backend-profiles");
      return isConfiguredExternalOrigin(url);
    },
    clearPageBadge: () => pageInteractions.setBadgeText(""),
    onBadgeError: (error) =>
      services.errorHandling.captureError(error, {
        context: "page-wake-check",
        errorClass: "green",
      }),
  });
}
