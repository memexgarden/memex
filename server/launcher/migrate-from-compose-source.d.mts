import type { Effect } from "effect";

type Log = (message: string) => void;

export function composeCommand(composeDir: string): string[];
export function stopsWriters(options: {
  composeDir: string | null;
  sourceDbUrl: string | null;
  skipComposeDown: boolean;
  writersStopped: boolean;
}): boolean;
export function withStoppedWriters<A>(
  compose: readonly string[],
  log: Log,
  work: Effect.Effect<A, unknown>,
): Effect.Effect<A, unknown>;
export function withSettingsRestored<A>(
  files: readonly string[],
  log: Log,
  work: Effect.Effect<A, unknown>,
): Effect.Effect<A, unknown>;
export function assertMovableSource(options: {
  repoRoot: string;
  query: (sql: string) => Effect.Effect<string, unknown>;
}): Effect.Effect<void, unknown>;
