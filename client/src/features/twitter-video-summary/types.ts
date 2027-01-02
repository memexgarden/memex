import type { Effect } from "effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";

export interface VideoSummaryGlobalReader {
  getUserId(): string | undefined;
  getHighlightColor(): number | undefined;
  cacheEntities(entities: ContentEntity[]): void;
  /** On the phone the sidebar is another view, which looks up the post. */
  isPageHelper?: boolean;
}

export interface TwitterVideoSummaryAssetServiceInterface {
  fetchSvg(url: string): Effect.Effect<string, Error>;
}
