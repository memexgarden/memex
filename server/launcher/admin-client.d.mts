import type { Effect } from "effect";

export function requestAdmin(
  request:
    | { operation: "restart" }
    | { operation: "performance"; preset: string }
    | { operation: "update"; manifest: unknown },
  socketPath?: string,
): Effect.Effect<void, Error>;
