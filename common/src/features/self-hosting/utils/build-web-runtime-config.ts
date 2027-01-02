import { resolveMemexPublicEndpoints } from "@app/common/features/core/utils/public-endpoints";
import type { MemexInstanceDiscovery } from "./contracts";
import type { MemexWebRuntimeConfig } from "./runtime-config";

export const MEMEX_RUNTIME_CONFIG_SCHEMA_VERSION = 2;

/**
 * The runtime config of a discovery that a schema already checked. Apart from
 * `runtime-config.ts`, so that a content script can use it without zod.
 */
export function buildMemexWebRuntimeConfig(
  discovery: MemexInstanceDiscovery,
  authStorageKey?: string,
): MemexWebRuntimeConfig {
  const endpoints = resolveMemexPublicEndpoints(discovery.publicOrigin);
  return {
    schemaVersion: MEMEX_RUNTIME_CONFIG_SCHEMA_VERSION,
    instanceId: discovery.instanceId,
    displayName: discovery.displayName,
    publicOrigin: endpoints.publicOrigin,
    discoveryUrl: endpoints.discoveryUrl,
    adminUrl: discovery.adminUrl,
    extensionPairingUrl: discovery.extensionPairingUrl,
    extensionId: discovery.extensionIds[0],
    publishableKey: discovery.publishableKey,
    authStorageKey,
    functionsUrl: endpoints.functionsUrl,
    providerRuntimeUrl: endpoints.providerRuntimeUrl,
    transcriptionUrl: endpoints.transcriptionUrl,
    imagesUrl: endpoints.mediaUrl,
    mediaUrl: endpoints.mediaUrl,
    capabilities: discovery.capabilities,
    serverVersion: discovery.serverVersion,
    protocolVersion: discovery.protocolVersion,
  };
}
