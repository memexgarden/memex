// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE,
  MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID,
  MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX,
  MEMEX_EXTENSION_COMMAND_REQUEST_EVENT,
  MEMEX_EXTENSION_COMMAND_RESPONSE_ELEMENT_PREFIX,
  MEMEX_EXTENSION_COMMANDS,
} from "@app/common/features/web-extension-api/utils/command-bridge-constants";
import { setupExtensionCommandContentBridge } from "./content-script-command-bridge";

const REQUEST_ID = "0123456789abcdef0123456789abcdef";
const OPEN_PAGE = {
  type: MEMEX_EXTENSION_COMMANDS.openPageWithSidebar,
  url: "https://example.com/",
};

let stop: () => void = () => undefined;

afterEach(() => {
  stop();
  document.documentElement
    .querySelectorAll(":scope > meta")
    .forEach((element) => element.remove());
});

function startBridge(answers: { originCheck: unknown; command?: unknown }) {
  const sent: unknown[] = [];
  const onError = vi.fn();
  stop = setupExtensionCommandContentBridge({
    runtime: {
      sendMessage: async (message: { type: string }) => {
        if (message.type === MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE) {
          return answers.originCheck;
        }
        sent.push(message);
        return answers.command;
      },
    } as never,
    onError,
  });
  return { sent, onError };
}

const isReady = () =>
  document.getElementById(MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID) !== null;

async function sendCommand(text: string): Promise<unknown> {
  await vi.waitFor(() => expect(isReady()).toBe(true));
  const request = document.createElement("meta");
  request.id = MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX + REQUEST_ID;
  request.textContent = text;
  document.documentElement.appendChild(request);
  window.dispatchEvent(new Event(MEMEX_EXTENSION_COMMAND_REQUEST_EVENT));
  expect(request.isConnected).toBe(false);
  const readAnswer = () =>
    document.getElementById(
      MEMEX_EXTENSION_COMMAND_RESPONSE_ELEMENT_PREFIX + REQUEST_ID,
    );
  await vi.waitFor(() => expect(readAnswer()).not.toBeNull());
  return JSON.parse(readAnswer()!.textContent ?? "");
}

it("relays only the known fields of a command and of its answer", async () => {
  const { sent } = startBridge({
    originCheck: { isConfiguredInstance: true },
    command: { status: "success", accountId: "account" },
  });

  expect(await sendCommand(JSON.stringify({ ...OPEN_PAGE, tabId: 7 }))).toEqual(
    { status: "success" },
  );
  expect(sent).toEqual([OPEN_PAGE]);
});

it.each([
  ["{", "Memex command is not valid"],
  [
    JSON.stringify({ ...OPEN_PAGE, url: "javascript:alert(1)" }),
    "This Memex extension does not support the command. Update the extension.",
  ],
  [JSON.stringify("a".repeat(5_000)), "Memex command is too large"],
])("refuses a wrong command (%#)", async (text, message) => {
  const { sent } = startBridge({ originCheck: { isConfiguredInstance: true } });

  expect(await sendCommand(text)).toEqual({ status: "error", message });
  expect(sent).toEqual([]);
});

it("says when the background did not answer the command", async () => {
  startBridge({ originCheck: { isConfiguredInstance: true } });

  expect(await sendCommand(JSON.stringify(OPEN_PAGE))).toEqual({
    status: "error",
    message: "The Memex extension did not answer the command",
  });
});

it("stays closed and reports it when the origin check failed", async () => {
  const { onError } = startBridge({ originCheck: undefined });

  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(isReady()).toBe(false);
});
