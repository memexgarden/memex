import type {
  WebViewRenderProcessGoneEvent,
  WebViewTerminatedEvent,
} from "react-native-webview/lib/WebViewTypes";
import type { MobileContentScriptErrorReportMessage } from "@app/common/features/mobile-browser/types";
import { CHILD_ERROR_REPORTS_PER_MINUTE } from "./welcome-screen-helpers";
import type { WelcomeScreenContext } from "./welcome-screen-sessions";

/** Android reports a lost render process, iOS an ended web content process. */
export type WebViewProcessGoneEvent =
  WebViewRenderProcessGoneEvent | WebViewTerminatedEvent;

const PROCESS_RECOVERY_INTERVAL_MS = 60_000;

export function getProcessGoneReason(
  event: WebViewProcessGoneEvent,
): "crash" | "killed" | "terminated" {
  if (!("didCrash" in event.nativeEvent)) return "terminated";
  return event.nativeEvent.didCrash ? "crash" : "killed";
}

/** A page that ends its process again at once must not start again forever. */
export function isProcessRecoveryAllowed(
  lastRecoveredAt: number | null,
): boolean {
  return (
    lastRecoveredAt == null ||
    Date.now() - lastRecoveredAt >= PROCESS_RECOVERY_INTERVAL_MS
  );
}

/**
 * Whether a reload can bring the page back. iOS keeps the web view, Android
 * does not.
 */
export function canReloadAfterProcessGone(
  event: WebViewProcessGoneEvent,
  lastRecoveredAt: number | null,
): boolean {
  return (
    getProcessGoneReason(event) === "terminated" &&
    isProcessRecoveryAllowed(lastRecoveredAt)
  );
}

export function allowChildErrorReport(
  deps: Pick<WelcomeScreenContext, "child">,
): boolean {
  const now = Date.now();
  deps.child.childErrorReportTimes = deps.child.childErrorReportTimes.filter(
    (time) => now - time < 60_000,
  );
  if (
    deps.child.childErrorReportTimes.length >= CHILD_ERROR_REPORTS_PER_MINUTE
  ) {
    return false;
  }
  deps.child.childErrorReportTimes.push(now);
  return true;
}
export function reportWebViewRuntimeError(
  deps: Pick<WelcomeScreenContext, "services">,
  message: MobileContentScriptErrorReportMessage,
  surface: "child" | "sidebar",
): void {
  const context = `${surface === "child" ? "child-webview" : "sidebar-view"}:sidebar-runtime${message.context ? `:${message.context}` : ""}`;
  if (message.kind === "message") {
    deps.services.errorHandling.captureMessage(message.message, {
      context,
    });
    return;
  }
  const error = new Error(message.message);
  if (message.name) {
    error.name = message.name;
  }
  if (message.stack) {
    error.stack = message.stack;
  }
  // Any website writes the website view's reports: never a red alert.
  const errorClass =
    surface === "child" && message.errorClass === "red"
      ? "yellow"
      : (message.errorClass ?? "yellow");
  deps.services.errorHandling.captureError(error, {
    context,
    errorClass,
  });
}
export const captureMobileWebViewError = (
  deps: Pick<WelcomeScreenContext, "services">,
  context: string,
  error: unknown,
) => {
  deps.services.errorHandling.captureError(error, {
    context,
    errorClass: "yellow",
  });
};
