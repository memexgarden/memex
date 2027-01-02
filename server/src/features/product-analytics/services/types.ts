import type { ProductAnalyticsConfig } from "@app/common/features/product-analytics/types";
import type { Effect } from "effect";

export interface MeasuredAccount {
  userId: string;
  /** Null for an account of hosted Memex. */
  deletionKey: ProductAnalyticsConfig["deletionKey"];
}

export interface ProductAnalyticsServiceInterface {
  /**
   * Deletes the events and recordings of an account. Hosted Memex can have some
   * without a yes. For an account of another server that never agreed, nothing
   * exists and nothing leaves the server.
   */
  deletePerson(account: MeasuredAccount): Effect.Effect<void, unknown>;
}

export interface UsageDataServiceInterface {
  /** Deletes the events and recordings under each code. */
  deleteUsageData(analyticsIds: string[]): Effect.Effect<void, unknown>;
}
