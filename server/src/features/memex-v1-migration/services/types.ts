import type { Effect } from "effect";

export class MigrationWorkerRequestError extends Error {
  readonly name = "MigrationWorkerRequestError";

  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

export interface MigrationWorkerServiceInterface {
  requestCollection(
    importId: string,
  ): Effect.Effect<void, MigrationWorkerRequestError>;
}
