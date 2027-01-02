import { Effect } from "effect";
import type { ProductAnalyticsServiceInterface } from "./types";

/** For a copy of Memex without a PostHog project. It has no usage data. */
export class DisabledProductAnalyticsService implements ProductAnalyticsServiceInterface {
  deletePerson(): Effect.Effect<void> {
    return Effect.void;
  }
}
