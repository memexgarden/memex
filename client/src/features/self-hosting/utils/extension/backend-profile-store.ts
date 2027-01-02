/** The stored servers of the extension, with the default server of the build. */
import { Effect } from "effect";
import {
  MEMEX_BACKEND_PROFILE_STORAGE_KEY,
  createMemexBackendProfile,
  type MemexBackendProfile,
  type MemexBackendProfileStore,
} from "@/features/self-hosting/utils/profiles";
import { memexBackendProfileStoreSchema } from "../profile-store-schema";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";
import { getPublishableKey } from "@/features/core/utils/api-url";
import {
  getBackendProfileConfig,
  getDefaultOrigin,
} from "./backend-profile-config";
import { cacheConfiguredOrigins } from "./configured-external-origins";
import { discoverServer } from "../discover-server";
import {
  readExtensionStorage,
  withStorageLock,
  writeExtensionStorage,
} from "../extension-storage";
import { createHostedDiscovery } from "../hosted-discovery";

export const withBackendProfileStoreLock = <A>(
  work: Effect.Effect<A, unknown>,
) => withStorageLock(MEMEX_BACKEND_PROFILE_STORAGE_KEY, work);

function createDefaultProfile(
  defaultOrigin: string,
): Effect.Effect<MemexBackendProfile, unknown> {
  const config = getBackendProfileConfig();
  if (
    defaultOrigin !== HOSTED_MEMEX_PUBLIC_ORIGIN &&
    !config.isLocalWebRuntime
  ) {
    return Effect.gen(function* () {
      const discovery = yield* discoverServer(defaultOrigin);
      return yield* Effect.try({
        try: () =>
          createMemexBackendProfile({ discovery, kind: "self-hosted" }),
        catch: (error) => error,
      });
    });
  }
  return Effect.try({
    try: () =>
      createMemexBackendProfile({
        discovery: createHostedDiscovery({
          hostedAppOrigin: config.hostedAppOrigin,
          hostedWebAppOrigin: config.hostedWebAppOrigin,
          extensionVersion: chrome.runtime.getManifest().version,
          publishableKey: getPublishableKey(),
        }),
        kind: "hosted",
      }),
    catch: (error) => error,
  });
}

/**
 * Resolves the stored servers with the default server of this build. `isStored`
 * is false while the storage does not have this default yet. A custom default
 * then answers a request first, unless the caller gives its profile.
 */
export function resolveBackendProfileStore(
  store: MemexBackendProfileStore | undefined,
  knownDefault?: MemexBackendProfile,
): Effect.Effect<
  { store: MemexBackendProfileStore; isStored: boolean },
  unknown
> {
  const { bundledWebAppOrigin } = getBackendProfileConfig();
  return Effect.gen(function* () {
    const defaultOrigin = getDefaultOrigin();
    const previousDefault =
      store?.defaultPublicOrigin ?? HOSTED_MEMEX_PUBLIC_ORIGIN;
    if (store && previousDefault === defaultOrigin) {
      cacheConfiguredOrigins(store, bundledWebAppOrigin);
      return { store, isStored: true };
    }

    const profiles = store?.profiles ?? [];
    const profile =
      profiles.find(
        (entry) => entry.discovery.publicOrigin === defaultOrigin,
      ) ??
      knownDefault ??
      (yield* createDefaultProfile(defaultOrigin));
    const active = profiles.find(
      (entry) => entry.id === store?.activeProfileId,
    );
    const next: MemexBackendProfileStore = {
      schemaVersion: 1,
      defaultPublicOrigin: defaultOrigin,
      profiles: [
        ...profiles.filter((entry) => entry.id !== profile.id),
        profile,
      ],
      activeProfileId:
        active && active.discovery.publicOrigin !== previousDefault
          ? active.id
          : profile.id,
    };
    cacheConfiguredOrigins(next, bundledWebAppOrigin);
    return { store: next, isStored: false };
  });
}

export function readBackendProfileStore(
  knownDefault?: MemexBackendProfile,
): Effect.Effect<
  { store: MemexBackendProfileStore; isStored: boolean },
  unknown
> {
  return readExtensionStorage(MEMEX_BACKEND_PROFILE_STORAGE_KEY).pipe(
    Effect.flatMap((raw) => {
      const parsed = memexBackendProfileStoreSchema.safeParse(raw);
      return resolveBackendProfileStore(
        parsed.success ? parsed.data : undefined,
        knownDefault,
      );
    }),
  );
}

export const loadBackendProfileStore = () =>
  readBackendProfileStore().pipe(Effect.map(({ store }) => store));

export function saveBackendProfileStore(
  store: MemexBackendProfileStore,
): Effect.Effect<void, unknown> {
  return Effect.try({
    try: () => memexBackendProfileStoreSchema.parse(store),
    catch: (error) => error,
  }).pipe(
    Effect.flatMap((value) =>
      writeExtensionStorage(MEMEX_BACKEND_PROFILE_STORAGE_KEY, value),
    ),
  );
}
