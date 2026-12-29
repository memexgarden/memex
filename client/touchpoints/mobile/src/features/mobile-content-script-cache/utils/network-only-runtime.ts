import { Effect } from "effect";
import type { MobileContentScriptServiceInterface } from "../services/types";
import type { MobileContentScriptManifest } from "../types";
import { getNetworkDrawerTarget } from "./cache-metadata";
import { dropMemoryChunks, type DrawerChunkState } from "./drawer-chunks";
import { fetchCompatibleManifest, fetchScript } from "./runtime-download";
import { assertCompatibleUrl } from "./runtime-manifest";
import { getFirstStageManifest } from "./stage-manifest";

/** The runtime of a cache Logic without a disk, kept in memory. */
export interface NetworkRuntimeState {
  manifest: MobileContentScriptManifest | null;
  source: string | null;
  drawerSource: string | null;
}

export function createNetworkRuntimeState(): NetworkRuntimeState {
  return { manifest: null, source: null, drawerSource: null };
}

export function getNetworkRuntime(
  state: Pick<NetworkRuntimeState, "manifest" | "source">,
): { source: string; version: string } | null {
  return state.source && state.manifest
    ? { source: state.source, version: state.manifest.version }
    : null;
}

/**
 * Downloads the core script when the manifest has another version. Returns
 * the new version, or null when nothing changed.
 */
export function refreshNetworkRuntime(deps: {
  service: MobileContentScriptServiceInterface;
  manifestUrl: string;
  appVersion: string;
  isProduction: boolean;
  state: NetworkRuntimeState;
  chunkState: Pick<DrawerChunkState, "memorySources">;
}): Effect.Effect<string | null, unknown> {
  const { state } = deps;
  return Effect.gen(function* () {
    yield* Effect.try({
      try: () =>
        assertCompatibleUrl({
          manifestUrl: deps.manifestUrl,
          isProduction: deps.isProduction,
        }),
      catch: (error) => error,
    });
    const manifest = yield* fetchCompatibleManifest(deps);
    const firstStage = yield* Effect.try({
      try: () => getFirstStageManifest(manifest),
      catch: (error) => error,
    });
    if (
      state.source &&
      state.manifest?.version === manifest.version &&
      getFirstStageManifest(state.manifest).scriptUrl === firstStage.scriptUrl
    ) {
      return null;
    }

    const source = yield* fetchScript({
      service: deps.service,
      stage: firstStage,
    });
    state.manifest = manifest;
    state.source = source;
    state.drawerSource = null;
    dropMemoryChunks(deps.chunkState, [manifest.version]);
    return manifest.version;
  });
}

export function ensureNetworkDrawerReady(
  deps: {
    service: MobileContentScriptServiceInterface;
    state: Pick<NetworkRuntimeState, "manifest" | "drawerSource">;
  },
  runtimeVersion: string | undefined,
): Effect.Effect<void, unknown> {
  const { service, state } = deps;
  return Effect.gen(function* () {
    const manifest = state.manifest;
    const { drawer } = yield* Effect.try({
      try: () => getNetworkDrawerTarget(manifest, runtimeVersion),
      catch: (error) => error,
    });
    if (state.drawerSource) {
      return;
    }
    const source = yield* fetchScript({ service, stage: drawer });
    if (manifest !== state.manifest) {
      return yield* Effect.fail(
        new Error("Mobile sidebar runtime changed during drawer download"),
      );
    }
    state.drawerSource = source;
  });
}

export function getNetworkDrawerSource(
  state: Pick<NetworkRuntimeState, "manifest" | "drawerSource">,
  runtimeVersion: string | undefined,
): string | null {
  return !runtimeVersion || state.manifest?.version === runtimeVersion
    ? state.drawerSource
    : null;
}
