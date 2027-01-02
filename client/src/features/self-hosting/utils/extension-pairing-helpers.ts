import { Effect } from "effect";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";
import {
  createMemexBackendProfile,
  type MemexApprovedConnectPairing,
  type MemexBackendProfile,
  type MemexBackendProfileStore,
  type MemexPendingConnectRequestSummary,
} from "./profiles";
import { HOSTED_INSTANCE_ID } from "./hosted-discovery";
import { nameServerNotInList } from "./server-error";
import { isConnectPagePath } from "./extension/pairing-content-bridge";

const CONNECT_TTL_MS = 5 * 60 * 1000;
const NOT_APPROVED =
  "This sign-in is no longer valid. Reload the page and sign in again.";

/** The page may not do this. It is an answer to the page, not a fault. */
export class ConnectRefusedError extends Error {}

export type ApprovedPairing = MemexApprovedConnectPairing & {
  /** The page of the active server got this approval without a question. */
  isAutomatic: boolean;
};
export type ConnectTarget = Pick<
  MemexApprovedConnectPairing,
  "kind" | "discovery"
>;

export interface ExtensionConnectWindowServiceInterface {
  /**
   * Shows the connect prompt in front, in the window that already has it when
   * there is one. Resolves to the ID of that window.
   */
  showConnectPrompt(
    url: string,
    currentWindowId?: number,
  ): Effect.Effect<number | undefined, unknown>;
  hasOriginPermissions(origins: string[]): Effect.Effect<boolean, unknown>;
  openTab(url: string): Effect.Effect<void, unknown>;
}

export const refuse = () => Effect.fail(new ConnectRefusedError(NOT_APPROVED));

/** The origin of the sign-in page that sent a message. */
export function readConnectPage(
  sender: chrome.runtime.MessageSender,
  extensionId: string,
): Effect.Effect<string, ConnectRefusedError> {
  return Effect.try({
    try: () => new URL(sender.url || sender.tab?.url || ""),
    catch: () => null,
  }).pipe(
    Effect.filterOrFail(
      (url) =>
        sender.id === extensionId &&
        sender.frameId === 0 &&
        isConnectPagePath(url.pathname),
      () => null,
    ),
    Effect.map((url) => url.origin),
    Effect.mapError(
      () =>
        new ConnectRefusedError(
          "Only the sign-in page of a Memex server can connect the extension.",
        ),
    ),
  );
}

export const servesOrigin = (
  { discovery }: MemexBackendProfile,
  origin: string,
) =>
  discovery.publicOrigin === origin ||
  new URL(discovery.appUrl).origin === origin;

/**
 * Memex Cloud itself. The default server of a local build has the kind
 * "hosted" too, but it pairs with codes like a self-hosted server.
 */
export const isMemexCloud = ({ kind, discovery }: ConnectTarget) =>
  kind === "hosted" && discovery.publicOrigin === HOSTED_MEMEX_PUBLIC_ORIGIN;

export const findActiveProfile = (store: MemexBackendProfileStore) =>
  store.profiles.find(({ id }) => id === store.activeProfileId);

/** The ID selects the stored server, so no server may claim another's ID. */
export function checkServerId(
  store: MemexBackendProfileStore,
  { kind, discovery }: ConnectTarget,
): Effect.Effect<void, Error> {
  const isTaken =
    kind === "self-hosted" &&
    (discovery.instanceId === HOSTED_INSTANCE_ID ||
      store.profiles.some(
        (entry) =>
          entry.id === discovery.instanceId &&
          (entry.kind !== "self-hosted" ||
            entry.discovery.publicOrigin !== discovery.publicOrigin),
      ));
  return isTaken
    ? Effect.fail(
        new Error(
          `${new URL(discovery.publicOrigin).host} has the same ID as another server in the list, so Memex cannot add it.`,
        ),
      )
    : Effect.void;
}

/** The server to store after its sign-in, and the entry that it replaces. */
export function planServer(
  store: MemexBackendProfileStore,
  approved: ApprovedPairing,
): Effect.Effect<
  { server: MemexBackendProfile; previous: MemexBackendProfile | undefined },
  unknown
> {
  return Effect.gen(function* () {
    const { kind, discovery, isAutomatic } = approved;
    const now = Date.now();
    const entries = store.profiles.filter(
      (entry) =>
        entry.kind === kind &&
        entry.discovery.publicOrigin === discovery.publicOrigin,
    );
    const previous =
      entries.find(({ id }) => id === discovery.instanceId) ?? entries[0];
    // The person can choose another server while this page signs in. Its page
    // must not take the extension back without a question.
    if (isAutomatic && previous?.id !== store.activeProfileId) {
      return yield* refuse();
    }
    if (kind === "hosted") {
      if (!previous) {
        return yield* Effect.fail(
          new Error(nameServerNotInList(discovery.publicOrigin)),
        );
      }
      // The build describes Memex Cloud, also after its server answered.
      return { server: { ...previous, lastUsedAt: now }, previous };
    }
    yield* checkServerId(store, approved);
    const server = yield* Effect.try({
      try: () => createMemexBackendProfile({ discovery, kind, now }),
      catch: (error) => error,
    });
    if (previous) server.createdAt = previous.createdAt;
    if (previous?.id === server.id) {
      server.authStorageKey = previous.authStorageKey;
    }
    return { server, previous };
  });
}

/** Lets the page of this origin sign the extension in one time. */
export function createApproval(
  request: ConnectTarget &
    Pick<ApprovedPairing, "requestId" | "origin" | "isAutomatic">,
): ApprovedPairing {
  const now = Date.now();
  return {
    ...request,
    instanceId: request.discovery.instanceId,
    nonce: Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
    createdAt: now,
    expiresAt: now + CONNECT_TTL_MS,
  };
}

export function pruneExpiredApprovals(
  approvals: Record<string, ApprovedPairing>,
): Record<string, ApprovedPairing> {
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(approvals).filter(([, entry]) => entry.expiresAt > now),
  );
}

export function createPendingRequestSummary({
  origin,
  discovery,
  isAlreadyConnected,
}: {
  origin: string;
  discovery: ConnectTarget["discovery"];
  isAlreadyConnected: boolean;
}): MemexPendingConnectRequestSummary {
  const now = Date.now();
  return {
    requestId: crypto.randomUUID(),
    origin,
    instanceId: discovery.instanceId,
    displayName: discovery.displayName,
    serverVersion: discovery.serverVersion,
    createdAt: now,
    expiresAt: now + CONNECT_TTL_MS,
    isAlreadyConnected,
  };
}

export function withActiveServer(
  store: MemexBackendProfileStore,
  server: MemexBackendProfile,
  previous?: MemexBackendProfile,
): MemexBackendProfileStore {
  return {
    ...store,
    profiles: previous
      ? store.profiles.map((entry) => (entry === previous ? server : entry))
      : [...store.profiles, server],
    activeProfileId: server.id,
  };
}

export const noAccessError = (origin: string) =>
  new Error(
    `Memex cannot access ${new URL(origin).host}. Allow access to this site in the extension settings of your browser, then try again.`,
  );

export function failWhenAborted(
  signal: AbortSignal,
): Effect.Effect<never, Error> {
  return Effect.callback((resume) => {
    const abort = () => resume(refuse());
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
}
