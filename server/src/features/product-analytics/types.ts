import type { Effect } from "effect";

/** The public function of memex.garden, which needs no sign-in. */
export const DELETE_USAGE_DATA_FUNCTION = "delete-usage-data";

/** The same for each accepted code, so it does not tell whether data existed. */
export type DeleteUsageDataOutput = { ok: true };

export interface DeleteUsageDataLogicInterface {
  execute(payload: unknown): Effect.Effect<DeleteUsageDataOutput, unknown>;
}
