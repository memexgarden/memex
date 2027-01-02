/**
 * Asks the HTML page for its static startup message, then fails again so that
 * error reporting still sees the failure. No UI code is loaded at this point.
 */
export function showStartupError(error: unknown): never {
  window.dispatchEvent(new Event("memex-startup-error"));
  throw error;
}
