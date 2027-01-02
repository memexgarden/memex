import { getActionFailureMessage } from "@/features/web-extension-api/utils/invalidated-extension-message";
import { reportLazyLoadErrorOnce } from "@/features/core/live/ui/lazy-ui-modules";
import type { YouTubeInjectionCore } from "./youtube-injection-types";

export function reportYoutubeError(
  ctx: Pick<YouTubeInjectionCore, "deps" | "getInputs">,
  {
    error,
    context,
    message,
    errorClass = "red",
  }: {
    error: unknown;
    context: string;
    message: string;
    errorClass?: "red" | "yellow";
  },
): void {
  ctx.deps.bgModules.errorHandling.events.emitDetached({
    type: "captureError",
    error,
    options: { context, errorClass },
  });
  ctx.getInputs().events.emitDetached({
    type: "showError",
    errorCategory: errorClass,
    message: getActionFailureMessage(ctx.deps.services.webExtension, message),
  });
}

/** The hover and the press that share a load get the same error. */
export function captureMenuLoadError(
  ctx: Pick<YouTubeInjectionCore, "deps">,
  error: unknown,
): void {
  reportLazyLoadErrorOnce(error, () =>
    ctx.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "youtube-toolbar-menu:load", errorClass: "yellow" },
    }),
  );
}

export function showMenuLoadError(
  ctx: Pick<YouTubeInjectionCore, "deps" | "getInputs">,
): void {
  ctx.getInputs().events.emitDetached({
    type: "showError",
    errorCategory: "red",
    message: getActionFailureMessage(
      ctx.deps.services.webExtension,
      "Memex could not load this. Please try again.",
    ),
  });
}

/** For an action on a page without a video, such as a playlist link. */
export function showNoYoutubeVideo(
  ctx: Pick<YouTubeInjectionCore, "getInputs">,
): void {
  ctx.getInputs().events.emitDetached({
    type: "showError",
    errorCategory: "red",
    message:
      "Could not find a YouTube video on this page. Open a video and try again.",
  });
}
