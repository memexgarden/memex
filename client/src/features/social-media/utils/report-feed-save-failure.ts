import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/core/utils/social-provider-error-code";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import type { ExtUIEvent } from "@/features/core/live/ui/types";

type FeedSaveDeps = Pick<
  ContentScriptServicesDeps,
  "bgModules" | "getServices"
>;
type UpgradeFlow = ReturnType<FeedSaveDeps["getServices"]>["upgradeFlow"];

const OUT_OF_CREDITS_ERROR_CODES: unknown[] = [
  "INSUFFICIENT_CREDITS",
  "SAVE_CONTENT_INSUFFICIENT_CREDITS",
];

export function isSocialProviderNotConfiguredFeedError(
  error: unknown,
): boolean {
  const errorCode =
    error != null && typeof error === "object" && "errorCode" in error
      ? (error as { errorCode?: unknown }).errorCode
      : undefined;
  return errorCode === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE;
}

export function failedFeedSaveRequest(
  request: { id: string; url: string } | undefined,
  error: unknown,
) {
  return request &&
    (isSocialProviderNotConfiguredFeedError(error) ||
      isAccountChangedError(error))
    ? { ...request, errorHandled: true }
    : request;
}

/**
 * Handles feed save failures: opens the pricing page when credits are
 * exhausted, emits a single social-provider-not-configured error toast
 * without reporting, and reports every other failure (including a rejected
 * pricing-page request).
 */
export function reportFeedSaveFailureEffect({
  error,
  context,
  upgrade,
  deps,
  uiEvents,
}: {
  error: unknown;
  context: string;
  upgrade: Pick<
    Parameters<UpgradeFlow["requestUpgradeFlow"]>[0],
    "source" | "windowObject"
  >;
  deps: FeedSaveDeps;
  uiEvents?: Pick<EventEmitter<ExtUIEvent>, "emitDetached">;
}): Effect.Effect<void> {
  const reportEffect = (failure: unknown) =>
    Effect.sync(() =>
      deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error: failure,
        options: { context, errorClass: "red" },
      }),
    );
  if (isSocialProviderNotConfiguredFeedError(error)) {
    return Effect.sync(() => {
      uiEvents?.emitDetached({
        type: "showError",
        errorCategory: "red",
        message: "Saving YouTube and X is not set up on this server.",
        errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
      });
    });
  }
  const errorCode =
    error instanceof Error && "errorCode" in error
      ? error.errorCode
      : undefined;
  if (!OUT_OF_CREDITS_ERROR_CODES.includes(errorCode)) {
    return reportEffect(error);
  }
  return Effect.tryPromise({
    try: () =>
      deps.getServices().upgradeFlow.requestUpgradeFlow({
        ...upgrade,
        pricingHeaderTitle: "You're out of credits",
      }),
    catch: (upgradeError) => upgradeError,
  }).pipe(Effect.asVoid, Effect.catch(reportEffect));
}
