import { Effect } from "effect";
import type {
  SaveContentBulkImportRunnerServiceInterface,
  SaveContentBulkImportRunnerTriggerInput,
} from "./types";

export class TestSaveContentBulkImportRunnerService implements SaveContentBulkImportRunnerServiceInterface {
  readonly triggers: SaveContentBulkImportRunnerTriggerInput[] = [];

  /** With an error, the workers cannot be reached. */
  constructor(private readonly options: { error?: Error } = {}) {}

  trigger(
    input: SaveContentBulkImportRunnerTriggerInput,
  ): Effect.Effect<void, Error> {
    return Effect.suspend(() => {
      this.triggers.push(input);
      const { error } = this.options;
      return error ? Effect.fail(error) : Effect.void;
    });
  }
}
