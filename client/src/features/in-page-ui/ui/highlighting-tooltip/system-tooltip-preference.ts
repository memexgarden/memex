import { Effect } from "effect";
import { MOBILE_SYSTEM_TOOLTIP_KEY } from "../../types";
import type { HighlightingTooltipCore } from "./tooltip-core";
import { reportHighlightError } from "./tooltip-error-report";

/**
 * Reads the device preference for the toolbar. The switch in the selection
 * options and the one in the sidebar's menu change it
 * (`../sidebar/system-tooltip-setting-logic.ts`).
 */
export function createSystemTooltipPreference(ctx: HighlightingTooltipCore) {
  let requested: AbortSignal | undefined;
  let revision = 0;

  return {
    load() {
      const signal = ctx.getSignal();
      const { renderMode, isSidebarReady } = ctx.getInputs();
      if (
        renderMode !== "mobile-browser" ||
        isSidebarReady === false ||
        signal.aborted ||
        signal === requested
      )
        return;
      requested = signal;
      const atStart = revision;
      return ctx.executeTask("loadSystemTooltip", () =>
        Effect.tryPromise({
          try: () =>
            ctx.deps.bgModules.settings.getLocalSetting(
              MOBILE_SYSTEM_TOOLTIP_KEY,
            ),
          catch: (error) => error,
        }).pipe(
          Effect.map((value) => {
            // A choice made meanwhile is newer than this read.
            if (signal.aborted || revision !== atStart) return;
            ctx.setState({ systemTooltipEnabled: value === true });
          }),
          Effect.tapError((error) =>
            Effect.sync(() =>
              reportHighlightError(ctx, {
                error,
                context: "highlighting-tooltip:system-menu",
                message: "Could not load the system tooltip setting.",
                shouldNotify: () => !signal.aborted,
              }),
            ),
          ),
        ),
      );
    },
    receive(enabled: boolean) {
      revision += 1;
      ctx.setState({ systemTooltipEnabled: enabled });
    },
  };
}
