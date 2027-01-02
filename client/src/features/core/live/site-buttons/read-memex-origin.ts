import { getMemexBaseUrl } from "@/features/core/utils/memex-url-utils";
import { MEMEX_BACKEND_PROFILE_STORAGE_KEY } from "@/features/self-hosting/utils/backend-profile-storage-key";
import type { MemexBackendProfileStore } from "@/features/self-hosting/utils/profiles";

/**
 * The origin of the Memex server that the person chose. The background checks
 * the list of servers before it stores it. Without a list, the extension uses
 * the server of its build.
 * It runs without Effect. Reviewed: RX-15
 */
export async function readMemexOrigin(
  storage: Pick<chrome.storage.StorageArea, "get">,
): Promise<string> {
  const stored = await storage.get(MEMEX_BACKEND_PROFILE_STORAGE_KEY);
  const store = stored[MEMEX_BACKEND_PROFILE_STORAGE_KEY] as
    Partial<MemexBackendProfileStore> | undefined;
  const active =
    store?.schemaVersion === 1
      ? store.profiles?.find(({ id }) => id === store.activeProfileId)
      : undefined;
  return active?.discovery?.publicOrigin || getMemexBaseUrl();
}
