import type { WebExtensionServiceInterface } from "@/features/web-extension-api/types";

export function resolveExtensionUpdateVersion(
  webExtension: Pick<WebExtensionServiceInterface, "getManifestVersion">,
  releaseVersion: string,
  newVersion?: string,
): string {
  if (newVersion != null && newVersion.length > 0) {
    return newVersion;
  }

  try {
    const manifestVersion = webExtension.getManifestVersion();
    if (manifestVersion != null && manifestVersion.length > 0) {
      return manifestVersion;
    }
  } catch {
    // The runtime may already be invalidated by the time this overlay renders.
  }

  return releaseVersion;
}
