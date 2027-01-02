import { Effect } from "effect";
import type { UserXApiAccess } from "~/features/twitter/types";
import type { XSyncStorageInterface } from "../storage/types";
import type { XSyncApiServiceInterface } from "../types";
import { attempt } from "../../core/utils/attempt";
import { toOwnKeyAuth } from "./x-sync-items";
import {
  X_SYNC_BOOKMARK_IMPORT_LIMIT,
  X_SYNC_IMPORT_FEEDS,
  type XSyncImportEstimate,
  type XSyncImportFeed,
} from "@app/common/features/x-sync/types";

const X_OWNED_READ_USD = 0.001;
const HOSTED_OWN_KEY_CREDITS_PER_ITEM = 0.5;

interface XImportEstimateDeps {
  services: { xSync: Pick<XSyncApiServiceInterface, "getAccount"> };
  storage: { xSync: Pick<XSyncStorageInterface, "getConnection"> };
  resolveXApiAccess(userId: string): Promise<UserXApiAccess>;
  isSelfHosted: boolean;
}

export function getImportEstimate(
  deps: XImportEstimateDeps,
  userId: string,
): Effect.Effect<XSyncImportEstimate, unknown> {
  return Effect.gen(function* () {
    const connection = yield* deps.storage.xSync.getConnection(userId);
    if (connection?.authMode !== "own_keys") {
      return yield* Effect.fail(
        new Error("Importing requires your own X API keys"),
      );
    }
    if (!connection.enabled) {
      return yield* Effect.fail(new Error("X sync is off. Reconnect X first"));
    }

    // The keys can be gone since the connection was read. The import would then
    // not run, so the keys of Memex must not pay for its estimate.
    const access = yield* attempt(() => deps.resolveXApiAccess(userId));
    if (access.source !== "own_keys") {
      return yield* Effect.fail(
        new Error("Importing requires your own X API keys"),
      );
    }
    const account = yield* deps.services.xSync.getAccount(
      toOwnKeyAuth(access).user,
    );
    const counts: Record<
      XSyncImportFeed,
      { count: number; isUpperLimit: boolean }
    > = {
      bookmark: {
        count: X_SYNC_BOOKMARK_IMPORT_LIMIT,
        isUpperLimit: true,
      },
      like: { count: account.likeCount, isUpperLimit: false },
      post: { count: account.postCount, isUpperLimit: true },
      following: { count: account.followingCount, isUpperLimit: false },
      follower: { count: account.followersCount, isUpperLimit: false },
    };
    const creditsPerItem = deps.isSelfHosted
      ? 0
      : HOSTED_OWN_KEY_CREDITS_PER_ITEM;

    return {
      items: X_SYNC_IMPORT_FEEDS.map((feed) => ({
        feed,
        ...counts[feed],
        xCostUsd: counts[feed].count * X_OWNED_READ_USD,
        memexCredits: counts[feed].count * creditsPerItem,
      })),
    };
  });
}
