import type { MobileContentScriptStorageInterface } from "../storage/types";
import type { MobileContentScriptCacheMetadata } from "../types";
import { dropMemoryChunks, type DrawerChunkState } from "./drawer-chunks";

/** Drops sources for runtime versions the cache no longer keeps. */
export async function releaseRuntimeSources(params: {
  state: Pick<DrawerChunkState, "memorySources">;
  keptVersions: (string | undefined)[];
  droppedRuntime: MobileContentScriptCacheMetadata | null | undefined;
  /** Null in development, which keeps no source on disk. */
  storage: Pick<
    MobileContentScriptStorageInterface,
    "deleteRuntimeSources"
  > | null;
  onError: (error: unknown) => void;
}): Promise<void> {
  const { keptVersions, droppedRuntime, storage } = params;
  dropMemoryChunks(params.state, keptVersions);
  if (
    !droppedRuntime ||
    keptVersions.includes(droppedRuntime.version) ||
    !storage
  ) {
    return;
  }
  try {
    await storage.deleteRuntimeSources(droppedRuntime);
  } catch (error) {
    params.onError(error);
  }
}
