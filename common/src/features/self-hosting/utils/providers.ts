import { z } from "zod";
import {
  MEMEX_SOCIAL_OPERATIONS,
  MEMEX_SOCIAL_PROVIDER_MODES,
  type MemexSocialProviderCapabilities,
} from "../types";
const memexSocialOperationSchema = z.enum(MEMEX_SOCIAL_OPERATIONS);
export const memexSocialProviderModeSchema = z.enum(
  MEMEX_SOCIAL_PROVIDER_MODES,
);

export const memexSocialProviderCapabilitiesSchema = z.object({
  mode: memexSocialProviderModeSchema,
  platforms: z.record(z.string(), memexSocialProviderModeSchema).optional(),
  operations: z.array(memexSocialOperationSchema),
  configured: z.boolean(),
}) satisfies z.ZodType<MemexSocialProviderCapabilities>;
