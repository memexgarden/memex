import {
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
} from "@app/common/features/self-hosting/utils/pairing-protocol";
import {
  FAILED_START,
  holdWakeEvent,
  holdWakeMessage,
} from "@/features/web-extension-api/utils/wake-event";
import { MEMEX_BACKEND_PROFILE_COMMAND } from "../backend-profile-command";
import { MEMEX_SERVER_UPDATE_NOTICE_MESSAGE } from "./server-update-messages";

/**
 * The events of the backend profile runtime, which starts only after the active
 * profile is loaded. Call this in the first turn of the service worker.
 */
export function holdBackendProfileWakeEvents(
  browser: Pick<typeof chrome, "runtime">,
) {
  const { onMessage } = browser.runtime;
  const holdCommand = (type: string) =>
    holdWakeMessage({
      onMessage,
      type,
      failedStartAnswer: { ok: false, error: FAILED_START },
    });
  const holdPageMessage = (type: string) =>
    holdWakeMessage({
      onMessage,
      type,
      failedStartAnswer: { status: "error", message: FAILED_START },
    });
  const messages = {
    updateNotice: holdCommand(MEMEX_SERVER_UPDATE_NOTICE_MESSAGE),
    command: holdCommand(MEMEX_BACKEND_PROFILE_COMMAND),
    connectProbe: holdPageMessage(MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE),
    connectRequest: holdPageMessage(MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE),
    pairing: holdPageMessage(MEMEX_EXTENSION_PAIRING_MESSAGE),
  };
  return {
    ...messages,
    updateAvailable: holdWakeEvent(browser.runtime.onUpdateAvailable),
    failStart: () =>
      Object.values(messages).forEach((held) => held.failStart()),
  };
}

export type BackendProfileWakeEvents = ReturnType<
  typeof holdBackendProfileWakeEvents
>;
