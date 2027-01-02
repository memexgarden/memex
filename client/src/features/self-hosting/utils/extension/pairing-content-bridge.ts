import {
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_REQUEST_EVENT,
  MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
} from "@app/common/features/self-hosting/utils/pairing-protocol";

const REQUEST_ID_PATTERN = /^[a-f0-9-]{36}$/;
const CONNECT_PAGE_PATHS = ["/auth", "/login", "/get-started"];
/**
 * Any website can ask, so no other message and no other field may reach the
 * background.
 */
const FORWARDED_MESSAGES: unknown[] = [
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
];

/** The pages of a Memex server that sign the person in. */
export const isConnectPagePath = (pathname: string): boolean =>
  CONNECT_PAGE_PATHS.includes(pathname.replace(/\/+$/, ""));

/**
 * Carries the requests of a sign-in page to the background, which checks and
 * answers them. The page can send more than one at a time. Every tab holds
 * this, so it has no rules of its own and uses no package.
 */
export function setupSelfHostedPairingContentBridge(): () => void {
  const handleRequest = () => {
    if (window.top !== window || !isConnectPagePath(window.location.pathname)) {
      return;
    }
    const requestElements = document.querySelectorAll<HTMLElement>(
      `[id^="${MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX}"]`,
    );
    for (const requestElement of requestElements) {
      const requestId = requestElement.id.slice(
        MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX.length,
      );
      const rawMessage = requestElement.textContent ?? "";
      requestElement.remove();
      if (!REQUEST_ID_PATTERN.test(requestId)) continue;
      forwardMessage(rawMessage, (response) =>
        publishResponse(requestId, response),
      );
    }
  };

  window.addEventListener(MEMEX_EXTENSION_PAIRING_REQUEST_EVENT, handleRequest);
  return () =>
    window.removeEventListener(
      MEMEX_EXTENSION_PAIRING_REQUEST_EVENT,
      handleRequest,
    );
}

/** The page gets each failure as an answer. */
function forwardMessage(
  rawMessage: string,
  answer: (response: unknown) => void,
): void {
  const refuse = (message: string | undefined) =>
    answer({ status: "error", message });
  try {
    const { type, instanceId, nonce, code } = JSON.parse(rawMessage);
    if (!FORWARDED_MESSAGES.includes(type)) {
      throw new Error("Invalid pairing request");
    }
    chrome.runtime.sendMessage(
      { type, instanceId, nonce, code },
      {},
      (response: unknown) => {
        const { lastError } = chrome.runtime;
        if (lastError) refuse(lastError.message);
        else answer(response ?? { status: "error" });
      },
    );
  } catch (error) {
    // The page listens for the answer only after its request event ends.
    window.setTimeout(
      () => refuse(error instanceof Error ? error.message : String(error)),
      0,
    );
  }
}

function publishResponse(requestId: string, response: unknown): void {
  const element = document.createElement("meta");
  element.id = `${MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX}${requestId}`;
  element.textContent = JSON.stringify(response);
  document.documentElement.appendChild(element);
  window.dispatchEvent(new Event(MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT));
  window.setTimeout(() => element.remove(), 1_000);
}
