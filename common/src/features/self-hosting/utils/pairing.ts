import { z } from "zod";

import {
  MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE,
  MEMEX_EXTENSION_PAIRING_MESSAGE,
} from "./pairing-protocol";

export * from "./pairing-protocol";

export const memexPendingPairingSchema = z.object({
  profileId: z.string().uuid(),
  instanceId: z.string().uuid(),
  origin: z.string().url(),
  nonce: z.string().min(32).max(256),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
});

export const memexExtensionConnectProbeMessageSchema = z.object({
  type: z.literal(MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE),
});

export const memexExtensionConnectRequestMessageSchema = z.object({
  type: z.literal(MEMEX_EXTENSION_CONNECT_REQUEST_MESSAGE),
});

export const memexExtensionPairingMessageSchema = z.object({
  type: z.literal(MEMEX_EXTENSION_PAIRING_MESSAGE),
  instanceId: z.string().uuid(),
  nonce: z.string().min(32).max(256),
  code: z.string().min(32).max(512),
});

export type MemexExtensionConnectProbeResponse =
  | { status: "ok"; isActiveOrigin: false }
  /** Null when the extension is signed out. */
  | { status: "ok"; isActiveOrigin: true; accountId: string | null }
  | { status: "error"; message?: string };

export type MemexExtensionConnectRequestResponse =
  | { status: "approved"; instanceId: string; nonce: string }
  | { status: "connected" }
  | { status: "denied" }
  | { status: "error"; message?: string };

export type MemexExtensionPairingCompleteResponse =
  { status: "success" } | { status: "error"; message?: string };

export const memexCreatePairingCodeRequestSchema = z.object({
  extensionId: z.string().regex(/^[a-p]{32}$/),
  instanceId: z.string().uuid(),
  nonce: z.string().min(32).max(256),
  session: z.object({
    accessToken: z.string().min(20),
    refreshToken: z.string().min(1).max(4096),
    expiresAt: z.number().int().positive().nullable(),
  }),
});

export const memexCreatePairingCodeResponseSchema = z.object({
  code: z.string().min(32),
  expiresAt: z.number().int().positive(),
});

export const memexExchangePairingCodeRequestSchema = z.object({
  instanceId: z.string().uuid(),
  nonce: z.string().min(32).max(256),
  code: z.string().min(32).max(512),
});

export const memexExchangePairingCodeResponseSchema = z.object({
  accessToken: z.string().min(20),
  refreshToken: z.string().min(1).max(4096),
  expiresAt: z.number().int().positive().nullable(),
});
