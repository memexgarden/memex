import { Cause, Effect } from "effect";
import { getHighlightTooltipSetting } from "../../utils/highlight-tooltip-settings";
import { resolveCurrentContentEntity } from "./contracts";
import type { HighlightingTooltipCore } from "./tooltip-core";
import { reportHighlightError } from "./tooltip-error-report";

type ResetTooltip = { resetTooltipState(): void };

/**
 * Rule W: a setting that the user changed is saved also after the tooltip
 * closes, and so is its failure report.
 */
function saveTooltipSettingEffect(
  ctx: Pick<HighlightingTooltipCore, "deps" | "getInputs">,
  config: { enabled?: boolean; blocklist?: string[] },
): Effect.Effect<void, unknown> {
  return Effect.uninterruptible(
    Effect.tryPromise({
      try: () =>
        ctx.deps.globalLogic.plugins.settings.updateSettingConfig(
          "highlightTooltip",
          config,
        ),
      catch: (error) => error,
    }).pipe(
      Effect.tapCause((cause) =>
        Effect.sync(() =>
          reportHighlightError(ctx, {
            error: Cause.squash(cause),
            context: "highlighting-tooltip:save-setting",
            message: "Could not save the highlight tooltip setting.",
          }),
        ),
      ),
    ),
  );
}

/** Turns the highlight tooltip setting on or off. */
export function toggleHighlightTooltipSettingEffect(
  ctx: Pick<HighlightingTooltipCore, "deps" | "getSignal" | "getInputs"> &
    ResetTooltip,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const signal = ctx.getSignal();
    const nextEnabled = !(
      getHighlightTooltipSetting(
        ctx.deps.globalLogic.plugins.settings.state.settings,
      )?.config?.enabled ?? false
    );
    yield* saveTooltipSettingEffect(ctx, { enabled: nextEnabled });
    if (signal.aborted) return;
    if (!nextEnabled) {
      ctx.resetTooltipState();
    }
    ctx.getInputs().events.emitDetached({
      type: "showSaveNotification",
      notificationType: "highlightTooltip",
      status: nextEnabled ? "enabled" : "disabled",
    });
  }).pipe(
    // The save already reported its failure, and no caller handles one.
    Effect.ignore,
  );
}

/** Turns the highlight tooltip setting on and opens the tooltip again. */
export async function turnOnHighlightTooltip(
  ctx: Pick<
    HighlightingTooltipCore,
    "deps" | "setState" | "getSignal" | "getInputs" | "executeTask"
  >,
): Promise<void> {
  const signal = ctx.getSignal();
  await ctx.executeTask("enableTooltip", () =>
    saveTooltipSettingEffect(ctx, { enabled: true }).pipe(
      Effect.map(() => {
        if (signal.aborted) {
          return;
        }
        ctx.getInputs().events.emitDetached({
          type: "showSaveNotification",
          notificationType: "highlightTooltip",
          status: "enabled",
        });
        ctx.setState({
          isDisabledForSession: false,
          isMoreMenuOpen: false,
        });
      }),
    ),
  );
}

/** Adds the current page to the blocklist of the highlight tooltip. */
export async function addCurrentPageToTooltipBlocklist(
  ctx: Pick<
    HighlightingTooltipCore,
    | "deps"
    | "getConnectionSignal"
    | "getInputs"
    | "executeTask"
    | "getOwnerWindow"
  > &
    ResetTooltip,
): Promise<void> {
  const signal = ctx.getConnectionSignal();
  const setting = getHighlightTooltipSetting(
    ctx.deps.globalLogic.plugins.settings.state.settings,
  );
  const currentContentEntity = resolveCurrentContentEntity(
    ctx.deps.globalLogic.state,
  );
  const currentUrl =
    currentContentEntity?.url ??
    ctx.getOwnerWindow().location.href.split("#")[0];
  const blocklist = setting?.config?.blocklist ?? [];

  await ctx.executeTask("blockTooltip", () =>
    saveTooltipSettingEffect(ctx, {
      blocklist: blocklist.includes(currentUrl)
        ? blocklist
        : [...blocklist, currentUrl],
    }).pipe(
      Effect.map(() => {
        if (!signal.aborted) {
          ctx.resetTooltipState();
        }
      }),
    ),
  );
}
