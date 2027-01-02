import type { FeatureSettingsReader } from "../../types";

/** A retry and its count belong to the payment method that enabled indexing. */
export function watchBackfillPayment({
  features,
  origin,
  signal,
  invalidate,
}: {
  features: FeatureSettingsReader;
  origin: string;
  signal: AbortSignal;
  invalidate: () => void;
}) {
  let previous = features.state.featuresByOrigin[origin];
  return (disconnectedOrigin?: string) => {
    if (signal.aborted) return;
    if (disconnectedOrigin === origin) return invalidate();
    const next = features.state.featuresByOrigin[origin];
    // The balance clears optimistically and can return after a failed disconnect.
    // A new connection can still be loading when the count starts.
    if (
      previous &&
      (!next ||
        previous.startedAt !== next.startedAt ||
        previous.openRouter.configured !== next.openRouter.configured ||
        previous.openRouter.restartRequired !==
          next.openRouter.restartRequired ||
        (!next.openRouter.configured &&
          previous.memexServices.connected &&
          !next.memexServices.connected))
    ) {
      invalidate();
      return;
    }
    previous = next;
  };
}
