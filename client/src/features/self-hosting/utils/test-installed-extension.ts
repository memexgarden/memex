import { onTestFinished } from "vitest";
import {
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
  MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_REQUEST_EVENT,
  MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT,
} from "@app/common/features/self-hosting/utils/pairing";

export const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";
export const NONCE = "a".repeat(64);

type Answer = Promise<object> | object | string;

/**
 * The outer side of the page: an extension whose content script answers in the
 * document. `received` has every message that the page sent.
 */
export function installExtension(
  answers: { probe?: Answer; connect?: Answer; complete?: Answer } = {},
) {
  const received: { type: string }[] = [];
  const current = {
    [MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE]: answers.probe ?? {
      status: "ok",
      isActiveOrigin: false,
    },
    [MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE]: answers.connect ?? {
      status: "approved",
      instanceId: INSTANCE_ID,
      nonce: NONCE,
    },
    [MEMEX_EXTENSION_PAIRING_MESSAGE]: answers.complete ?? {
      status: "success",
    },
  } as Record<string, Answer>;
  const handleRequest = () => {
    const request = document.querySelector<HTMLElement>(
      `[id^="${MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX}"]`,
    );
    if (!request) return;
    const requestId = request.id.slice(
      MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX.length,
    );
    const message = JSON.parse(request.textContent ?? "") as { type: string };
    request.remove();
    received.push(message);
    void Promise.resolve(current[message.type]).then((answer) => {
      const element = document.createElement("meta");
      element.id = MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX + requestId;
      element.textContent =
        typeof answer === "string" ? answer : JSON.stringify(answer);
      document.documentElement.appendChild(element);
      window.dispatchEvent(
        new window.Event(MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT),
      );
    });
  };
  window.addEventListener(MEMEX_EXTENSION_PAIRING_REQUEST_EVENT, handleRequest);
  onTestFinished(() =>
    window.removeEventListener(
      MEMEX_EXTENSION_PAIRING_REQUEST_EVENT,
      handleRequest,
    ),
  );
  return {
    received,
    types: () => received.map(({ type }) => type),
    answerConnect: (answer: Answer) => {
      current[MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE] = answer;
    },
    answerComplete: (answer: Answer) => {
      current[MEMEX_EXTENSION_PAIRING_MESSAGE] = answer;
    },
  };
}
