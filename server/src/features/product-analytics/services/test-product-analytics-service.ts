import { Effect } from "effect";
import type {
  MeasuredAccount,
  ProductAnalyticsServiceInterface,
} from "./types";

export class TestProductAnalyticsService implements ProductAnalyticsServiceInterface {
  readonly deleted: MeasuredAccount[] = [];

  constructor(private readonly options: { error?: Error } = {}) {}

  deletePerson(account: MeasuredAccount): Effect.Effect<void, unknown> {
    const { error } = this.options;
    if (error) return Effect.fail(error);
    return Effect.sync(() => {
      this.deleted.push(account);
    });
  }
}
