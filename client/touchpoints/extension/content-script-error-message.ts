import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import type { RpcEvent } from "@/features/web-extension-rpc/types";

/** Reports the errors of the start script, which has no RPC client. */
export function createErrorReporter(logger: LoggerServiceInterface) {
  return (
    error: unknown,
    context: string,
    errorClass: "red" | "yellow" | "green" = "red",
  ): void => {
    if (errorClass === "red") {
      logger.error("The content script failed", { error, context });
    }
    // Nobody can hear it after an update of the extension.
    if (!chrome.runtime?.id) return;
    const event: ErrorHandlingBackgroundEvent = {
      type: "captureError",
      // An `Error` loses its fields in a message.
      error:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : error,
      options: { context, errorClass },
    };
    const message: RpcEvent = {
      type: "RPC_EVENT",
      moduleName: "errorHandling",
      event: "event",
      args: [event],
    };
    chrome.runtime.sendMessage(message).catch(() => undefined);
  };
}
