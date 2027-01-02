import { gatewayJson, namespaceEnvironment } from "./fixture-gateway.ts";
import type { ExtensionNamespace } from "./namespace.ts";

/**
 * Removes the stored copy of a video. Everyone shares that copy and a known
 * video is not processed again, so an earlier run would hide the processing.
 */
export async function forgetStoredVideo(
  namespace: ExtensionNamespace,
  videoId: string,
): Promise<void> {
  const env = await namespaceEnvironment(namespace);
  await gatewayJson(
    namespace,
    `/api/v1/rest/content_entities?type=in.(youtube,youtubeShorts)&external_id=eq.${encodeURIComponent(videoId)}`,
    {
      method: "DELETE",
      headers: {
        "x-memex-key": env.MEMEX_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.MEMEX_SERVICE_ROLE_KEY}`,
        prefer: "return=minimal",
      },
      operation: "Stored video removal",
    },
  );
}
