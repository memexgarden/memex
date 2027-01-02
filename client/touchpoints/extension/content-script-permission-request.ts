import { Effect } from "effect";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { waitForAbort } from "@/features/core/utils/cache-read";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import { tryAsync } from "@/features/global-ui-state/ui/content-script-save-helpers";
import { AUTO_MODE_STORAGE_KEY } from "@/features/in-page-ui/storage/auto-mode-storage";
import type { LocalStorageStorageInterface } from "@/features/local-storage/storage/types";

/** Shows the request once, when the settings asked for it on this page. */
export function showWaitingPermissionRequest(deps: {
  globalLogic: Pick<ContentScriptGlobalUILogic, "setPermissionRequestVisible">;
  localStorage: LocalStorageStorageInterface;
  logger: LoggerServiceInterface;
  signal: AbortSignal;
}): void {
  const { globalLogic, localStorage, logger, signal } = deps;
  void runBoundaryEffect(
    Effect.gen(function* () {
      const waiting = yield* tryAsync(() =>
        localStorage.getItem<string>(AUTO_MODE_STORAGE_KEY),
      );
      if (waiting !== "true") return;
      globalLogic.setPermissionRequestVisible(true);
      yield* tryAsync(() => localStorage.removeItem(AUTO_MODE_STORAGE_KEY));
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          logger.error("Failed to load permission request state", { error }),
        ),
      ),
      Effect.raceFirst(waitForAbort(signal)),
    ),
  );
}
