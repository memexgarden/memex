import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import {
  MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE,
  MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID,
  MEMEX_EXTENSION_COMMAND_READY_EVENT,
  MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX,
  MEMEX_EXTENSION_COMMAND_REQUEST_EVENT,
  MEMEX_EXTENSION_COMMAND_REQUEST_ID_PATTERN,
  MEMEX_EXTENSION_COMMAND_REQUEST_MAX_LENGTH,
  MEMEX_EXTENSION_COMMAND_RESPONSE_ELEMENT_PREFIX,
  MEMEX_EXTENSION_COMMAND_RESPONSE_EVENT,
  type MemexExtensionCommandOriginCheckResponse,
  type MemexExtensionCommandResponse,
} from "@app/common/features/web-extension-api/utils/command-bridge-protocol";

const NO_ANSWER = "The Memex extension did not answer the command";

/**
 * Relays allowlisted commands from a Memex web app page to the background.
 * It runs in the top frame only and relays only after the background confirms
 * that the page's origin is a configured Memex instance. The page never
 * reaches `chrome.runtime`; the content script forwards only the parsed
 * command fields.
 */
export function setupExtensionCommandContentBridge(params: {
  runtime: Pick<typeof chrome.runtime, "sendMessage">;
  onError(error: unknown): void;
}): () => void {
  if (window.top !== window) {
    return () => undefined;
  }

  let isReady = false;
  let isDisposed = false;

  const handleRequest = () => {
    if (!isReady) return;
    const requestElements = document.querySelectorAll<HTMLElement>(
      `[id^="${MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX}"]`,
    );
    for (const requestElement of requestElements) {
      const requestId = requestElement.id.slice(
        MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX.length,
      );
      const rawCommand = requestElement.textContent ?? "";
      requestElement.remove();
      if (!MEMEX_EXTENSION_COMMAND_REQUEST_ID_PATTERN.test(requestId)) {
        continue;
      }
      void runBoundaryEffect(relayCommand(rawCommand)).then((response) =>
        publishResponse(requestId, response),
      );
    }
  };

  // A tab loads zod only for a command, and most pages never send one.
  const loadSchemas = Effect.tryPromise({
    try: () =>
      import("@app/common/features/web-extension-api/utils/command-bridge-schemas"),
    catch: (error) => error,
  }).pipe(
    Effect.tapError((error) => Effect.sync(() => params.onError(error))),
    Effect.mapError(() => new Error(NO_ANSWER)),
  );

  /** The page gets each failure as an answer. */
  const relayCommand = (
    rawCommand: string,
  ): Effect.Effect<MemexExtensionCommandResponse> =>
    Effect.gen(function* () {
      if (rawCommand.length > MEMEX_EXTENSION_COMMAND_REQUEST_MAX_LENGTH) {
        return yield* Effect.fail(new Error("Memex command is too large"));
      }
      const command = yield* Effect.try({
        try: (): unknown => JSON.parse(rawCommand),
        catch: () => new Error("Memex command is not valid"),
      });
      const {
        memexExtensionCommandSchema,
        memexExtensionCommandResponseSchema,
      } = yield* loadSchemas;
      const parsedCommand = memexExtensionCommandSchema.safeParse(command);
      if (!parsedCommand.success) {
        return yield* Effect.fail(
          new Error(
            "This Memex extension does not support the command. Update the extension.",
          ),
        );
      }
      const response = memexExtensionCommandResponseSchema.safeParse(
        yield* Effect.tryPromise({
          try: (): Promise<unknown> =>
            params.runtime.sendMessage(parsedCommand.data),
          catch: (error) => error,
        }),
      );
      if (!response.success) return yield* Effect.fail(new Error(NO_ANSWER));
      return response.data;
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          status: "error" as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );

  const announceReady = () => {
    if (!document.getElementById(MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID)) {
      const element = document.createElement("meta");
      element.id = MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID;
      document.documentElement.appendChild(element);
    }
    window.dispatchEvent(new Event(MEMEX_EXTENSION_COMMAND_READY_EVENT));
  };

  window.addEventListener(MEMEX_EXTENSION_COMMAND_REQUEST_EVENT, handleRequest);

  void (async () => {
    try {
      const response:
        Partial<MemexExtensionCommandOriginCheckResponse> | undefined =
        await params.runtime.sendMessage({
          type: MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE,
        });
      // The background answers nothing when its check failed.
      if (typeof response?.isConfiguredInstance !== "boolean") {
        throw new Error("The background did not check the origin of the page");
      }
      if (isDisposed || !response.isConfiguredInstance) return;
      isReady = true;
      announceReady();
    } catch (error) {
      if (!isDisposed) params.onError(error);
    }
  })();

  return () => {
    isDisposed = true;
    isReady = false;
    window.removeEventListener(
      MEMEX_EXTENSION_COMMAND_REQUEST_EVENT,
      handleRequest,
    );
    document.getElementById(MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID)?.remove();
  };
}

function publishResponse(
  requestId: string,
  response: MemexExtensionCommandResponse,
): void {
  const element = document.createElement("meta");
  element.id = `${MEMEX_EXTENSION_COMMAND_RESPONSE_ELEMENT_PREFIX}${requestId}`;
  element.textContent = JSON.stringify(response);
  document.documentElement.appendChild(element);
  window.dispatchEvent(new Event(MEMEX_EXTENSION_COMMAND_RESPONSE_EVENT));
  window.setTimeout(() => element.remove(), 1_000);
}
