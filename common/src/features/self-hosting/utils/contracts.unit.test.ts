import { expect, it } from "vitest";
import {
  evaluateMemexCompatibility,
  MEMEX_PROTOCOL_VERSION,
} from "./contracts";
import { buildMemexInstanceDiscovery } from "./discovery";
import { memexReleaseManifestPayloadSchema } from "./releases";

const buildDiscovery = (
  overrides: Partial<Parameters<typeof buildMemexInstanceDiscovery>[0]> = {},
) =>
  buildMemexInstanceDiscovery({
    instanceId: "11111111-1111-4111-8111-111111111111",
    displayName: "My Memex",
    serverVersion: "2.0.0",
    protocolVersion: MEMEX_PROTOCOL_VERSION,
    minExtensionVersion: "1.0.0",
    maxExtensionVersion: null,
    recommendedExtensionVersion: "1.5.0",
    publicOrigin: "https://memex.example.com",
    publishableKey: "mx_publishable_test_key",
    extensionIds: ["jafcdndekgfbdajgmkiogbjackacckdp"],
    capabilities: { emailAuth: true },
    ...overrides,
  });

it("accepts a client newer than every configured version, even with a legacy maximum", () => {
  const result = evaluateMemexCompatibility({
    discovery: buildDiscovery({ maxExtensionVersion: "2.0.0" }),
    client: {
      clientType: "extension",
      clientVersion: "99.0.0",
      protocolMin: MEMEX_PROTOCOL_VERSION,
      protocolMax: MEMEX_PROTOCOL_VERSION,
    },
  });

  expect(result).toMatchObject({
    status: "compatible",
    blocked: false,
    componentToUpdate: null,
  });
});

it("keeps protocol, minimum, and recommended compatibility checks", () => {
  const discovery = buildDiscovery();

  expect(
    evaluateMemexCompatibility({
      discovery,
      client: {
        clientType: "extension",
        clientVersion: "2.0.0",
        protocolMin: MEMEX_PROTOCOL_VERSION + 1,
        protocolMax: MEMEX_PROTOCOL_VERSION + 1,
      },
    }),
  ).toMatchObject({
    status: "server_update_required",
    blocked: true,
    componentToUpdate: "server",
  });

  expect(
    evaluateMemexCompatibility({
      discovery: buildDiscovery({
        protocolVersion: MEMEX_PROTOCOL_VERSION + 1,
      }),
      client: {
        clientType: "extension",
        clientVersion: "2.0.0",
        protocolMin: MEMEX_PROTOCOL_VERSION,
        protocolMax: MEMEX_PROTOCOL_VERSION,
      },
    }),
  ).toMatchObject({
    status: "extension_update_required",
    blocked: true,
    componentToUpdate: "extension",
  });

  expect(
    evaluateMemexCompatibility({
      discovery,
      client: {
        clientType: "extension",
        clientVersion: "0.9.0",
        protocolMin: MEMEX_PROTOCOL_VERSION,
        protocolMax: MEMEX_PROTOCOL_VERSION,
      },
    }),
  ).toMatchObject({
    status: "extension_update_required",
    blocked: true,
    componentToUpdate: "extension",
  });

  expect(
    evaluateMemexCompatibility({
      discovery,
      client: {
        clientType: "extension",
        clientVersion: "1.2.0",
        protocolMin: MEMEX_PROTOCOL_VERSION,
        protocolMax: MEMEX_PROTOCOL_VERSION,
      },
    }),
  ).toMatchObject({
    status: "extension_update_recommended",
    blocked: false,
    componentToUpdate: "extension",
  });
});

it("parses release manifests with both null and legacy string maxExtensionVersion", () => {
  const baseRecord = {
    version: "2.0.0",
    runtime: "native" as const,
    publishedAt: "2026-01-01T00:00:00.000Z",
    protocolVersion: 1,
    schemaVersion: 0,
    minExtensionVersion: "1.0.0",
    recommendedExtensionVersion: "1.5.0",
    artifacts: [],
    releaseNotesUrl: "https://memex.garden/releases",
    requiresBackup: true,
  };

  const parsed = memexReleaseManifestPayloadSchema.parse({
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2026-01-01T00:00:00.000Z",
    releases: [
      { ...baseRecord, maxExtensionVersion: null },
      { ...baseRecord, version: "1.9.0", maxExtensionVersion: "2.0.0" },
    ],
  });

  expect(parsed.releases[0]?.maxExtensionVersion).toBeNull();
  expect(parsed.releases[1]?.maxExtensionVersion).toBe("2.0.0");
});
