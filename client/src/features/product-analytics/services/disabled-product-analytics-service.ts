import { Effect } from "effect";
import type { ProductAnalyticsServiceInterface } from "./types";

export class DisabledProductAnalyticsService implements ProductAnalyticsServiceInterface {
  applyAccess(): Effect.Effect<void> {
    return Effect.void;
  }

  capture(): void {}
}
