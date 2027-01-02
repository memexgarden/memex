import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import {
  OPEN_PDF_MESSAGE,
  type OpenPdfResponse,
} from "@/features/pdf-open-prompt/types";

/** Its message is for the person. */
export class UnsupportedPdfError extends Error {
  constructor() {
    super("Memex cannot open this PDF.");
  }
}

/** Answers the button that the extension shows on a page with a PDF. */
export function createOpenPdfListener({
  open,
  errorHandling,
}: {
  open(request: { tabId: number; url: string }): Effect.Effect<void, unknown>;
  errorHandling: Pick<
    BackgroundModuleDeps["services"]["errorHandling"],
    "captureError"
  >;
}) {
  return (
    message: { type?: unknown; url?: unknown } | undefined,
    { tab }: chrome.runtime.MessageSender,
    sendResponse: (response: OpenPdfResponse) => void,
  ): boolean => {
    if (message?.type !== OPEN_PDF_MESSAGE) return false;
    const { url } = message;
    const tabId = tab?.id;
    if (typeof url !== "string" || tabId === undefined) {
      sendResponse({
        status: "error",
        message: new UnsupportedPdfError().message,
      });
      return false;
    }
    void runBoundaryEffect(
      open({ tabId, url }).pipe(
        Effect.match({
          onSuccess: () => sendResponse({ status: "success" }),
          onFailure: (error) => {
            errorHandling.captureError(error, {
              context: "onboarding:open-pdf",
              errorClass: "yellow",
            });
            sendResponse({
              status: "error",
              message:
                error instanceof UnsupportedPdfError
                  ? error.message
                  : "Memex could not open this PDF. Try again.",
            });
          },
        }),
      ),
    );
    return true;
  };
}
