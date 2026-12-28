import type { Effect } from "effect";
import type {
  PrefetchedXProfile,
  SaveContentBatchOutput,
  SaveContentItemInput,
} from "@app/common/features/page-interactions/handlers/types";
import type { SpecialTagType } from "@app/common/features/content-tags/types";

export { XSyncApiError } from "./utils/x-sync-api-error";

export type XAuth =
  | { kind: "oauth2"; accessToken: string }
  | {
      kind: "oauth1";
      apiKey: string;
      apiKeySecret: string;
      accessToken: string;
      accessTokenSecret: string;
    };

export type XRawRecord = Record<string, unknown>;

export interface XPostPage {
  posts: XRawRecord[];
  includes: {
    users?: XRawRecord[];
    media?: XRawRecord[];
    tweets?: XRawRecord[];
  };
  nextToken?: string;
}

export interface XProfilePage {
  profiles: PrefetchedXProfile[];
  nextToken?: string;
}

export interface XBookmarkFolder {
  id: string;
  name: string;
}

export interface XAccount {
  id: string;
  username: string;
  followersCount: number;
  followingCount: number;
  likeCount: number;
  postCount: number;
}

export type { XSyncApiServiceInterface } from "../social-content/services/types";

export interface XHistoryImportRunnerInput {
  userId: string;
}

export interface XHistoryImportRunnerServiceInterface {
  /** Starts the import in the background worker, which answers at once. */
  trigger(input: XHistoryImportRunnerInput): Effect.Effect<void, Error>;
}

export interface XPageParams {
  auth: XAuth;
  xUserId: string;
  maxResults: number;
  paginationToken?: string;
}

export type XSyncFeed = SpecialTagType;

export type SaveXSyncBatch = (params: {
  userId: string;
  items: SaveContentItemInput[];
}) => Promise<SaveContentBatchOutput>;
