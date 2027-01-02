import { Effect } from "effect";
import type { HighlightingTooltipCore } from "./tooltip-core";
import { reportHighlightError } from "./tooltip-error-report";
import { closeUsedSelection, readTooltipTarget } from "./tooltip-visibility";

/** Copy on the tap itself so WebKit still grants clipboard access. */
export function copyTooltipSelection(ctx: HighlightingTooltipCore) {
  const { range } = readTooltipTarget(ctx);
  if (!range) return;
  const text = range.toString();
  const signal = ctx.getConnectionSignal();
  return ctx.executeTask("copySelection", () =>
    Effect.tryPromise({
      try: () => ctx.deps.services.clipboard.copyText(text),
      catch: (error) => error,
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (!signal.aborted) closeUsedSelection(ctx, range);
        }),
      ),
      Effect.tapError((error) =>
        Effect.sync(() => {
          reportHighlightError(ctx, {
            error,
            context: "highlighting-tooltip:copy",
            shouldNotify: () => !signal.aborted,
            message: "Could not copy the selected text.",
          });
        }),
      ),
      // Rule W: dismissing the toolbar cannot cancel a submitted copy.
      Effect.uninterruptible,
    ),
  );
}
