import type { Browser } from "@e2e-dev/web";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionHarness } from "./helpers.ts";

const QUIET_MS = 1_000;

/**
 * Follows the code that the active tab loads from the extension. It empties the
 * tab, and lasts over navigations until `close()`.
 */
export async function followExtensionCode(
  extension: ExtensionHarness,
  browser: Browser,
) {
  const { session, close } = await extension.pauseExtensionFile(
    browser,
    "content-script-*",
  );
  let isCut = false;
  let lastLoad = Date.now();
  session.onEvent<{ requestId: string }>(
    "Fetch.requestPaused",
    ({ requestId }) => {
      lastLoad = Date.now();
      if (!isCut) {
        session.post("Fetch.continueRequest", { requestId });
        return;
      }
      session.post("Fetch.failRequest", {
        requestId,
        errorReason: "Failed",
      });
    },
  );
  return {
    /**
     * Waits until the tab loaded what the last action started, then refuses
     * each new file.
     */
    async cut(): Promise<void> {
      lastLoad = Date.now();
      while (Date.now() - lastLoad < QUIET_MS) await sleep(100);
      isCut = true;
    },
    close,
  };
}
