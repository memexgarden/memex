import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import type {
  AnalyticsAccess,
  ProductAnalyticsServiceInterface,
} from "./types";

export class FakeProductAnalyticsService implements ProductAnalyticsServiceInterface {
  accesses: AnalyticsAccess[] = [];
  events: ProductAnalyticsEvent[] = [];
  /** Each access and event in the order in which PostHog got them. */
  order: string[] = [];
  /** Set it to answer later, as a library that still loads, or to fail. */
  answer: Promise<void> = Promise.resolve();

  applyAccess(access: AnalyticsAccess): Effect.Effect<void, unknown> {
    this.accesses.push(access);
    this.order.push(access.mode);
    const { answer } = this;
    return Effect.tryPromise({ try: () => answer, catch: (error) => error });
  }

  capture(event: ProductAnalyticsEvent): void {
    this.events.push(event);
    this.order.push(event.name);
  }
}
