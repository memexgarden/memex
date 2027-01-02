import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { isSecureOrLocalUrl } from "@app/common/features/core/utils/instance/memex-compatibility-envelope";
import { getMemexVersionFormatIssue } from "@app/common/features/core/utils/instance/memex-version-format";
import {
  HOSTED_MEMEX_PUBLIC_ORIGIN,
  MEMEX_DISCOVERY_SCHEMA_VERSION,
  MEMEX_RUNTIME_CONFIG_GLOBAL,
  type GlobalWithMemexWebRuntimeConfig,
} from "@app/common/features/self-hosting/types";
import { buildMemexWebRuntimeConfig } from "@app/common/features/self-hosting/utils/build-web-runtime-config";
import type {
  MemexBackendProfile,
  MemexBackendProfileStore,
} from "@/features/self-hosting/utils/profiles";
import { attempt } from "../attempt";
import { MEMEX_BACKEND_PROFILE_STORAGE_KEY } from "../backend-profile-storage-key";
import { readExtensionStorage } from "../extension-storage";
import {
  getBackendProfileConfig,
  getDefaultOrigin,
} from "./backend-profile-config";
import { cacheConfiguredOrigins } from "./configured-external-origins";

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** Checks the parts of a profile that the runtime config and the origins use. */
function isReadyProfile(value: unknown): value is MemexBackendProfile {
  const profile = value as Partial<MemexBackendProfile> | null | undefined;
  const discovery = profile?.discovery;
  if (!isText(profile?.id) || !isText(profile.authStorageKey) || !discovery) {
    return false;
  }
  return (
    discovery.schemaVersion === MEMEX_DISCOVERY_SCHEMA_VERSION &&
    [
      discovery.instanceId,
      discovery.displayName,
      discovery.publishableKey,
    ].every(isText) &&
    [
      discovery.publicOrigin,
      discovery.appUrl,
      discovery.adminUrl,
      discovery.extensionPairingUrl,
    ].every((url) => isText(url) && isSecureOrLocalUrl(url)) &&
    isText(discovery.serverVersion) &&
    getMemexVersionFormatIssue(discovery.serverVersion) === null &&
    Number.isInteger(discovery.protocolVersion) &&
    discovery.protocolVersion > 0 &&
    Array.isArray(discovery.extensionIds) &&
    /^[a-p]{32}$/.test(discovery.extensionIds[0] ?? "") &&
    typeof discovery.capabilities === "object" &&
    discovery.capabilities !== null
  );
}

/** The store as the background wrote it for this build, or undefined. */
function readReadyStore(value: unknown): MemexBackendProfileStore | undefined {
  const store = value as Partial<MemexBackendProfileStore> | null | undefined;
  return store?.schemaVersion === 1 &&
    (store.defaultPublicOrigin ?? HOSTED_MEMEX_PUBLIC_ORIGIN) ===
      getDefaultOrigin() &&
    Array.isArray(store.profiles) &&
    store.profiles.every(isReadyProfile)
    ? (store as MemexBackendProfileStore)
    : undefined;
}

/**
 * Does what `initializeExtensionBackendProfile` does, without its schemas. The
 * background checks the store with them before it writes it. When the store is
 * missing, old or not as expected, that function loads and decides.
 */
export function initializeStoredBackendProfile(): Promise<void> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      const store = readReadyStore(
        yield* readExtensionStorage(MEMEX_BACKEND_PROFILE_STORAGE_KEY),
      );
      const active = store?.profiles.find(
        ({ id }) => id === store.activeProfileId,
      );
      if (!store || !active) {
        yield* attempt(async () => {
          const { initializeExtensionBackendProfile } =
            await import("./backend-profiles");
          await initializeExtensionBackendProfile();
        });
        return;
      }
      cacheConfiguredOrigins(
        store,
        getBackendProfileConfig().bundledWebAppOrigin,
      );
      (globalThis as GlobalWithMemexWebRuntimeConfig)[
        MEMEX_RUNTIME_CONFIG_GLOBAL
      ] = buildMemexWebRuntimeConfig(active.discovery, active.authStorageKey);
    }),
  );
}
