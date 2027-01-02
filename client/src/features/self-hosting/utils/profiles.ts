import { getMemexInstanceAuthStorageKey } from "@app/common/features/core/utils/instance/instance-auth-storage-key";
import type { MemexCompatibilityStatus } from "@app/common/features/self-hosting/types";
import type { MemexInstanceDiscovery } from "@app/common/features/self-hosting/utils/contracts";

export { MEMEX_BACKEND_PROFILE_STORAGE_KEY } from "./backend-profile-storage-key";
export const MEMEX_PENDING_PAIRING_STORAGE_KEY =
  "memex-self-hosting:pending-pairing:v1";
export const MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY =
  "memex-self-hosting:pending-connect-requests:v1";
export const MEMEX_COMPATIBILITY_STORAGE_KEY =
  "memex-self-hosting:compatibility:v1";

export type MemexPendingConnectRequestSummary = {
  requestId: string;
  origin: string;
  instanceId: string;
  displayName: string;
  serverVersion: string;
  createdAt: number;
  expiresAt: number;
  isAlreadyConnected: boolean;
};

export type MemexApprovedConnectPairing = {
  requestId: string;
  instanceId: string;
  origin: string;
  kind: MemexBackendProfile["kind"];
  discovery: MemexInstanceDiscovery;
  nonce: string;
  createdAt: number;
  expiresAt: number;
};

export type MemexBackendProfile = {
  id: string;
  kind: "hosted" | "self-hosted";
  discovery: MemexInstanceDiscovery;
  authStorageKey: string;
  createdAt: number;
  lastUsedAt: number;
};

export type MemexBackendProfileStore = {
  schemaVersion: 1;
  defaultPublicOrigin?: string;
  profiles: MemexBackendProfile[];
  activeProfileId: string;
};

export type MemexStoredCompatibility = {
  profileId: string;
  status: MemexCompatibilityStatus;
  blocked: boolean;
  componentToUpdate: "extension" | "server" | null;
  message: string;
  serverVersion: string;
  extensionVersion: string;
  checkedAt: number;
  helpUrl?: string;
};

/** The last answer of each server, by its profile ID. */
export type CompatibilityStore = Record<string, MemexStoredCompatibility>;

export const keepCompatibilityOfServers = (
  compatibility: CompatibilityStore,
  profiles: MemexBackendProfile[],
): CompatibilityStore =>
  Object.fromEntries(
    profiles.flatMap(({ id }) =>
      compatibility[id] ? [[id, compatibility[id]]] : [],
    ),
  );

export function createMemexBackendProfile({
  discovery,
  kind,
  now = Date.now(),
}: {
  discovery: MemexInstanceDiscovery;
  kind: MemexBackendProfile["kind"];
  now?: number;
}): MemexBackendProfile {
  return {
    id: discovery.instanceId,
    kind,
    discovery,
    authStorageKey: getMemexInstanceAuthStorageKey(discovery),
    createdAt: now,
    lastUsedAt: now,
  };
}

export function permissionPatternForOrigin(origin: string): string {
  return `${new URL(origin).origin}/*`;
}
