import { z } from "zod";
import { memexInstanceDiscoverySchema } from "@app/common/features/self-hosting/utils/contracts";
import type { MemexBackendProfileStore } from "./profiles";

/**
 * Another version of the extension can have written the stored servers, and only
 * this check finds an old format. Web pages use `stored-backend-profile` and do
 * not load it.
 */
export const memexBackendProfileStoreSchema = z.object({
  schemaVersion: z.literal(1),
  defaultPublicOrigin: z.string().url().optional(),
  profiles: z.array(
    z.object({
      id: z.string().uuid(),
      kind: z.enum(["hosted", "self-hosted"]),
      discovery: memexInstanceDiscoverySchema,
      authStorageKey: z.string().min(1),
      createdAt: z.number().int().nonnegative(),
      lastUsedAt: z.number().int().nonnegative(),
    }),
  ),
  activeProfileId: z.string().uuid(),
}) satisfies z.ZodType<MemexBackendProfileStore, z.ZodTypeDef, unknown>;
