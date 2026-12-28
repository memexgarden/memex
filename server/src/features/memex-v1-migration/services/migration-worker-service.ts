import { Effect } from "effect";
import {
  MigrationWorkerRequestError,
  type MigrationWorkerServiceInterface,
} from "./types";

export class MigrationWorkerService implements MigrationWorkerServiceInterface {
  constructor(
    private readonly deps: {
      origin: string | undefined;
      token: string | undefined;
    },
  ) {}

  requestCollection(
    importId: string,
  ): Effect.Effect<void, MigrationWorkerRequestError> {
    return this.request(importId).pipe(
      // The worker sleeps when idle, so the first request may only wake it.
      Effect.retry({ while: (error) => error.transient, times: 1 }),
    );
  }

  private request(
    importId: string,
  ): Effect.Effect<void, MigrationWorkerRequestError> {
    const origin = this.deps.origin?.trim();
    const token = this.deps.token?.trim();
    if (!origin?.startsWith("https://") || !token) {
      return Effect.fail(
        new MigrationWorkerRequestError(
          "The migration worker is not configured",
          false,
        ),
      );
    }
    return Effect.tryPromise({
      try: async () => {
        const response = await fetch(new URL("/admin/run-migration", origin), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-memex-migration-worker-token": token,
          },
          body: JSON.stringify({ runId: importId }),
          redirect: "error",
          signal: AbortSignal.timeout(9_000),
        });
        await response.body?.cancel();
        return response.status;
      },
      catch: () =>
        new MigrationWorkerRequestError(
          "The migration worker is not reachable",
          true,
        ),
    }).pipe(
      Effect.flatMap((status) =>
        status === 202
          ? Effect.void
          : Effect.fail(
              new MigrationWorkerRequestError(
                `The migration worker answered with status ${status}`,
                [502, 503, 504].includes(status),
              ),
            ),
      ),
    );
  }
}
