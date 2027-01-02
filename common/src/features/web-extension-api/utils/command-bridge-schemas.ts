/**
 * The checks of the messages between a web app page and the extension. A tab
 * must not load zod before a page sends a command, so load this module lazily.
 */
import { z } from "zod";
import { MEMEX_EXTENSION_COMMANDS } from "./command-bridge-constants";

const marketplaceDomainSchema = z.string().min(1).max(253);
const entityIdSchema = z.string().min(1).max(256);

export const memexExtensionCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(MEMEX_EXTENSION_COMMANDS.kindleImportStartLogin),
    marketplaceDomain: marketplaceDomainSchema.optional(),
    syncsPerDay: z.number().int().positive().max(1_440).optional(),
  }),
  z.object({
    type: z.literal(MEMEX_EXTENSION_COMMANDS.kindleImportForceSync),
    marketplaceDomain: marketplaceDomainSchema.optional(),
  }),
  z.object({
    type: z.literal(MEMEX_EXTENSION_COMMANDS.substackImportStart),
    url: z.string().url().max(2_048),
    mode: z.enum(["backfill", "delta", "single-post"]).optional(),
    limit: z.number().int().positive().optional(),
    since: z.string().max(64).nullable().optional(),
  }),
  z.object({
    type: z.literal(MEMEX_EXTENSION_COMMANDS.openPageAndScrollToSelector),
    contentId: entityIdSchema,
    selectorId: entityIdSchema,
    threadId: entityIdSchema.optional(),
  }),
  z.object({
    type: z.literal(MEMEX_EXTENSION_COMMANDS.openPageWithSidebar),
    url: z
      .string()
      .url()
      .regex(/^https?:/i)
      .max(4_000),
  }),
]);

/** A response carries a status and an optional message, never data. */
export const memexExtensionCommandResponseSchema = z.object({
  status: z.enum(["success", "error"]),
  message: z.string().optional(),
});
