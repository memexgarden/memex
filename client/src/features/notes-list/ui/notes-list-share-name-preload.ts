import { lazyShareDisplayNameGate } from "@/features/core/live/ui/lazy-app-ui-modules";
import { preloadLazyUIModule } from "@/features/core/live/ui/lazy-ui-modules";
import type { ExtUIContextType } from "@/features/core/live/ui/types";

export const preloadNotesShareDisplayNameGate = ({
  errorHandling,
}: Pick<ExtUIContextType["bgModules"], "errorHandling">): void =>
  preloadLazyUIModule(lazyShareDisplayNameGate, (error) =>
    errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: {
        context: "notes-list:preload-share-display-name-gate",
        errorClass: "yellow",
      },
    }),
  );
