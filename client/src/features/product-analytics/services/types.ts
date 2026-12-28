import type {
  MeasuredServer,
  ProductAnalyticsEvent,
} from "@app/common/features/product-analytics/types";
import type { Effect } from "effect";

/**
 * What may be sent, and until when. The service holds back everything else. It
 * also keeps the end times, in milliseconds, because a page can stay open.
 */
export type AnalyticsAccess =
  /** Nothing is sent and nothing stays in the browser. */
  | { mode: "off" }
  /** Off until it is known who uses the page. The page then counts for them. */
  | {
      mode: "paused";
      /** False after an account, whose code must not stay for the next person. */
      keepsVisitor: boolean;
    }
  /** Counts without an ID, without browser storage and without recordings. */
  | { mode: "anonymous"; /** Null for a visitor. */ endsAt: number | null }
  /**
   * Under a random ID that the browser keeps, without recordings. The visits
   * then belong to the account that the person creates later.
   */
  | { mode: "visitor" }
  /** Under the code of the account. */
  | {
      mode: "identified";
      analyticsId: string;
      endsAt: number;
      /** Only after a yes. */
      isRecorded: boolean;
    };

/** Facts about this copy of Memex that go with each event. */
export interface AnalyticsContext {
  server: MeasuredServer;
  surface: "web" | "mobile" | "extension";
  release: string;
  extension_installed?: boolean;
}

export interface ProductAnalyticsServiceInterface {
  /** The limit applies at once, also before the returned work has run. */
  applyAccess(access: AnalyticsAccess): Effect.Effect<void, unknown>;
  capture(event: ProductAnalyticsEvent): void;
}

export interface VisitorCountryServiceInterface {
  /** A code of two letters. Null when it is not known, or for Tor. Never fails. */
  read(): Effect.Effect<string | null>;
}
