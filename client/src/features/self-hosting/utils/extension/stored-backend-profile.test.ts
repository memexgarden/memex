import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeExtensionBackendProfile } from "./backend-profiles";
import { isConfiguredExternalOriginSync } from "./configured-external-origins";
import { initializeStoredBackendProfile } from "./stored-backend-profile";
import {
  HOSTED_ORIGIN,
  configure,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
  runtimeConfig,
} from "./test-backend-profile-runtime";

const STORE_KEY = "memex-self-hosting:backend-profiles:v1";
const loadSchemas = vi.hoisted(() => vi.fn());

vi.mock("./backend-profiles", async (importOriginal) => {
  const original = await importOriginal<typeof import("./backend-profiles")>();
  return {
    ...original,
    initializeExtensionBackendProfile: (
      ...args: Parameters<typeof original.initializeExtensionBackendProfile>
    ) => {
      loadSchemas();
      return original.initializeExtensionBackendProfile(...args);
    },
  };
});

beforeEach(() => {
  createBackendProfileRuntime();
});

afterEach(async () => {
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

const readStore = async () =>
  (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] as {
    schemaVersion: number;
    activeProfileId: string;
    profiles: { discovery: Record<string, unknown> }[];
  };

/** The config that the schemas make, and the same store for the next read. */
async function startBackground() {
  await initializeExtensionBackendProfile({ persistDefault: true });
  const config = runtimeConfig();
  Reflect.deleteProperty(globalThis, "__memexRuntimeConfig");
  loadSchemas.mockClear();
  return config;
}

it("gives the config of the schemas for the store of the background", async () => {
  const config = await startBackground();

  await initializeStoredBackendProfile();

  expect(loadSchemas).not.toHaveBeenCalled();
  expect(runtimeConfig()).toEqual(config);
  expect(isConfiguredExternalOriginSync(`${HOSTED_ORIGIN}/dashboard`)).toBe(
    true,
  );
});

it("leaves an empty store to the schemas", async () => {
  await initializeStoredBackendProfile();

  expect(loadSchemas).toHaveBeenCalledOnce();
  expect(runtimeConfig()).toMatchObject({ publicOrigin: HOSTED_ORIGIN });
});

it.each<[string, (store: Awaited<ReturnType<typeof readStore>>) => unknown]>([
  ["another version", (store) => ({ ...store, schemaVersion: 0 })],
  ["no active profile", (store) => ({ ...store, activeProfileId: "other" })],
  ["no list of profiles", (store) => ({ ...store, profiles: null })],
  [
    "an address without HTTPS",
    (store) => ({
      ...store,
      profiles: store.profiles.map((profile) => ({
        ...profile,
        discovery: { ...profile.discovery, publicOrigin: "http://memex.test" },
      })),
    }),
  ],
])("leaves a store with %s to the schemas", async (_name, change) => {
  await startBackground();
  await chrome.storage.local.set({ [STORE_KEY]: change(await readStore()) });

  await initializeStoredBackendProfile();

  expect(loadSchemas).toHaveBeenCalledOnce();
  expect(runtimeConfig()).toMatchObject({ publicOrigin: HOSTED_ORIGIN });
});

it("leaves the store of a build with another default server to the schemas", async () => {
  await startBackground();
  configure({
    hostedAppOrigin: "http://localhost:8787",
    isLocalWebRuntime: true,
  });

  await initializeStoredBackendProfile();

  expect(loadSchemas).toHaveBeenCalledOnce();
  expect(runtimeConfig()).toMatchObject({
    publicOrigin: "http://localhost:8787",
  });
});
