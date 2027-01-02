import type { PageWakeCheckResult } from "../types";

/** A page asks the background whether it needs the in-page UI. */
export const WAKE_CHECK_MESSAGE = "MEMEX_WAKE_CHECK";

export interface WakeCheckMessage {
  type: typeof WAKE_CHECK_MESSAGE;
  url: string;
}

/** The answer when the check fails. The UI reads the page itself, and shows what fails. */
export const FAILED_WAKE_CHECK: PageWakeCheckResult = {
  plan: { kind: "load-ui" },
  page: null,
};
