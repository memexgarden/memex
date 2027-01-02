import { Effect, Option } from "effect";
import type {
  AuthServiceInterface,
  AuthSessionPayload,
} from "@app/common/features/auth/services/types";
import {
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
  MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_REQUEST_EVENT,
  MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX,
  MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT,
} from "@app/common/features/self-hosting/utils/pairing-protocol";
import type {
  MemexExtensionConnectProbeResponse,
  MemexExtensionConnectRequestResponse,
  MemexExtensionPairingCompleteResponse,
} from "@app/common/features/self-hosting/utils/pairing";
import {
  getClientPublicEndpoints,
  getMemexWebRuntimeConfig,
} from "@/features/core/utils/api-url";
import {
  EXTENSION_NO_RESPONSE,
  type ExtensionPairingServiceInterface,
} from "../types";
import { attempt } from "./attempt";

const OFFICIAL_EXTENSION_ID = "jafcdndekgfbdajgmkiogbjackacckdp";
/** How long a page without the extension waits. */
const DETECTION_WINDOW_MS = 300;
/** The page can ask before the content script of the extension listens. */
const OFFER_INTERVAL_MS = 50;
/** The extension took the probe, but its background can still have to start. */
const PROBE_ANSWER_TIMEOUT_MS = 3_000;
/** The person can take minutes to accept or deny in the extension. */
const CONNECT_TIMEOUT_MS = 5 * 60_000;
const COMPLETE_TIMEOUT_MS = 30_000;

export interface InstalledExtension {
  installed: boolean;
  /** The account that the extension has on the server of this page. */
  accountId: string | null;
}

/** Whether a content script took the message, which removes its element. */
function offerMessage(requestId: string, text: string): boolean {
  const element = document.createElement("meta");
  element.id = MEMEX_EXTENSION_PAIRING_REQUEST_ELEMENT_PREFIX + requestId;
  element.textContent = text;
  document.documentElement.appendChild(element);
  window.dispatchEvent(new window.Event(MEMEX_EXTENSION_PAIRING_REQUEST_EVENT));
  const isTaken = !element.isConnected;
  element.remove();
  return isTaken;
}

function waitForResponseText(elementId: string): Effect.Effect<string> {
  return Effect.callback<string>((resume) => {
    const stop = () =>
      window.removeEventListener(MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT, read);
    const read = () => {
      const element = document.getElementById(elementId);
      if (!element) return;
      stop();
      element.remove();
      resume(Effect.succeed(element.textContent ?? ""));
    };
    window.addEventListener(MEMEX_EXTENSION_PAIRING_RESPONSE_EVENT, read);
    return Effect.sync(stop);
  });
}

/**
 * Sends a message to the content script of the extension and waits for its
 * answer. The page and the content script share only the document, so both
 * sides pass their messages in `<meta>` elements. Succeeds with null when no
 * content script takes the message.
 */
function sendToExtension<Response>({
  message,
  answerTimeoutMs,
}: {
  message: Record<string, string>;
  answerTimeoutMs: number;
}): Effect.Effect<Response | null, Error> {
  return Effect.gen(function* () {
    const requestId = crypto.randomUUID();
    const text = JSON.stringify(message);
    const taken = yield* Effect.gen(function* () {
      while (!offerMessage(requestId, text)) {
        yield* Effect.sleep(OFFER_INTERVAL_MS);
      }
    }).pipe(Effect.timeoutOption(DETECTION_WINDOW_MS));
    if (Option.isNone(taken)) return null;

    const answer = yield* waitForResponseText(
      MEMEX_EXTENSION_PAIRING_RESPONSE_ELEMENT_PREFIX + requestId,
    ).pipe(Effect.timeoutOption(answerTimeoutMs));
    if (Option.isNone(answer))
      return yield* Effect.fail(new Error(EXTENSION_NO_RESPONSE));
    return yield* Effect.try({
      try: () => JSON.parse(answer.value) as Response,
      catch: (cause) =>
        new Error("The extension returned an invalid response", { cause }),
    });
  });
}

/**
 * Whether this browser has the extension, and which account it has on the
 * server of this page. Fails only when an installed extension cannot tell.
 */
export function probeInstalledExtension(): Effect.Effect<
  InstalledExtension,
  Error
> {
  return Effect.gen(function* () {
    const response = yield* sendToExtension<MemexExtensionConnectProbeResponse>(
      {
        message: { type: MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE },
        answerTimeoutMs: PROBE_ANSWER_TIMEOUT_MS,
      },
    );
    if (!response) return { installed: false, accountId: null };
    if (response.status !== "ok") {
      return yield* Effect.fail(
        new Error(response.message ?? EXTENSION_NO_RESPONSE),
      );
    }
    return {
      installed: true,
      accountId: response.isActiveOrigin ? response.accountId : null,
    };
  });
}

/** Asks the extension to use this server. The person answers in the extension. */
export function requestExtensionConnect(): Effect.Effect<
  MemexExtensionConnectRequestResponse,
  Error
> {
  return sendToExtension<MemexExtensionConnectRequestResponse>({
    message: { type: MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE },
    answerTimeoutMs: CONNECT_TIMEOUT_MS,
  }).pipe(
    Effect.map(
      (response) =>
        response ?? { status: "error", message: EXTENSION_NO_RESPONSE },
    ),
  );
}

/** Gives the extension the one-time code that it exchanges for a session. */
export function completeExtensionConnect({
  instanceId,
  nonce,
  code,
}: {
  instanceId: string;
  nonce: string;
  code: string;
}): Effect.Effect<MemexExtensionPairingCompleteResponse, Error> {
  return sendToExtension<MemexExtensionPairingCompleteResponse>({
    message: { type: MEMEX_EXTENSION_PAIRING_MESSAGE, instanceId, nonce, code },
    answerTimeoutMs: COMPLETE_TIMEOUT_MS,
  }).pipe(
    Effect.map(
      (response) =>
        response ?? { status: "error", message: EXTENSION_NO_RESPONSE },
    ),
  );
}

/** The server of this page and the extension that it accepts. */
export function getExtensionConnectTarget(): {
  publicOrigin: string;
  extensionId: string;
} {
  const runtime = getMemexWebRuntimeConfig();
  return {
    publicOrigin:
      runtime?.publicOrigin || getClientPublicEndpoints().publicOrigin,
    extensionId: runtime?.extensionId || OFFICIAL_EXTENSION_ID,
  };
}

/**
 * Connects the extension to this server with the session of this page. Rule W:
 * the hand-off finishes also when the page's Logic closes.
 */
export function connectExtensionWithSession({
  auth,
  extensionPairing,
  publicOrigin,
  extensionId,
}: {
  auth: {
    refreshIdToken(): ReturnType<AuthServiceInterface["refreshIdToken"]>;
  };
  extensionPairing: ExtensionPairingServiceInterface;
  publicOrigin: string;
  extensionId: string;
}): Effect.Effect<"connected" | "denied", unknown> {
  return Effect.gen(function* () {
    const answer = yield* requestExtensionConnect();
    if (answer.status === "connected") return "connected" as const;
    if (answer.status === "denied") return "denied" as const;
    if (answer.status !== "approved") {
      return yield* Effect.fail(
        new Error(answer.message ?? EXTENSION_NO_RESPONSE),
      );
    }
    const { instanceId, nonce } = answer;
    // The wait for the person can outlast the access token.
    const session: AuthSessionPayload = yield* attempt(() =>
      auth.refreshIdToken(),
    );
    const { code } = yield* extensionPairing.createCode({
      publicOrigin,
      extensionId,
      instanceId,
      nonce,
      session,
    });
    const result = yield* completeExtensionConnect({ instanceId, nonce, code });
    if (result.status !== "success") {
      return yield* Effect.fail(
        new Error(result.message ?? EXTENSION_NO_RESPONSE),
      );
    }
    return "connected" as const;
  }).pipe(Effect.uninterruptible);
}
