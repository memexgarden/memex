import type { z } from "zod";
import type {
  memexExtensionCommandResponseSchema,
  memexExtensionCommandSchema,
} from "./command-bridge-schemas";

export * from "./command-bridge-constants";

export type MemexExtensionCommand = z.infer<typeof memexExtensionCommandSchema>;

export type MemexExtensionCommandResponse = z.infer<
  typeof memexExtensionCommandResponseSchema
>;

export type MemexExtensionCommandOriginCheckResponse = {
  isConfiguredInstance: boolean;
};
