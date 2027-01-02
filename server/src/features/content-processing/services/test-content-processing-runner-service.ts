import { Effect } from "effect";
import type { ContentProcessingRunnerServiceInterface } from "../types";

export class TestContentProcessingRunnerService implements ContentProcessingRunnerServiceInterface {
  readonly triggers: { processingRequestId: string }[] = [];

  trigger(input: { processingRequestId: string }): Effect.Effect<void> {
    return Effect.sync(() => {
      this.triggers.push(input);
    });
  }
}
