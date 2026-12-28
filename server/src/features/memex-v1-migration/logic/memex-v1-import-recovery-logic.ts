import { Logic } from "@app/common/features/core/logic/logic";
import { Effect } from "effect";
import type { BackendLogicProps } from "../../core/logic/types";
import type { MemexV1ImportStorageInterface } from "../storage/types";

// A collection that nothing worked on for a week must not start again by
// surprise.
const RECOVERY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface MemexV1ImportRecoveryLogicProps extends BackendLogicProps<
  never,
  "logger"
> {
  imports: Pick<
    MemexV1ImportStorageInterface,
    "listCollectingImports" | "failUnchangedCollection"
  >;
}

/**
 * Decides at service start what happens to the collections that a stop
 * interrupted. The bulk import workers continue an import that is collected.
 */
export class MemexV1ImportRecoveryLogic extends Logic<
  MemexV1ImportRecoveryLogicProps,
  Record<string, never>
> {
  constructor(deps: MemexV1ImportRecoveryLogicProps) {
    super({ deps, initialState: {} });
  }

  /** Returns the imports to resume, and ends the older ones as failed. */
  findImportsToResume(): Effect.Effect<string[], unknown> {
    return Effect.gen({ self: this }, function* () {
      const cutoff = Date.now() - RECOVERY_WINDOW_MS;
      const importIds: string[] = [];
      for (const v1Import of yield* this.deps.imports.listCollectingImports()) {
        if (Date.parse(v1Import.updated_at) >= cutoff) {
          importIds.push(v1Import.id);
          continue;
        }
        yield* this.deps.imports.failUnchangedCollection(
          v1Import,
          "This migration stopped before it finished. Start it again to continue from where it stopped.",
        );
        this.deps.services.logger.warn(
          "[user-data-migration-worker] ended an old unfinished import",
          { importId: v1Import.id, updatedAt: v1Import.updated_at },
        );
      }
      return importIds;
    });
  }
}
