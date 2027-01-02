import { Logic } from "@app/common/features/core/logic/logic";
import { Cause, Effect, Exit } from "effect";
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import {
  isContentApiContentType,
  type FetchedSocialContent,
  type ContentApiContentType,
} from "@app/common/features/content-api/types";
import type { MemexServicesCredential } from "@app/common/features/memex-services/types";
import { detectContentType } from "@app/common/features/core/utils/url-utils/detect-content-type";
import type {
  ReplayRecording,
  ProviderResponseTape,
} from "../../social-content/types";

import { MemexGardenNotConnectedError } from "../utils/memex-garden-not-connected-error";
type Dependencies = {
  usesGarden: (type: ContentApiContentType) => boolean;
  hasOwnXKeys: (userId: string) => Effect.Effect<boolean, unknown>;
  responseTape: Pick<
    ProviderResponseTape,
    "isReplayingProviderResponses" | "replayProviderResponses"
  >;
  readCredential: () => Promise<MemexServicesCredential | null>;
  requestContent: (
    credential: MemexServicesCredential,
    url: string,
    signal: AbortSignal,
  ) => Promise<FetchedSocialContent>;
};

/**
 * Replay only the URLs assigned to memex.garden. Other items in the same
 * save use the server's providers or the user's own X keys.
 */
export class ReplayMemexGardenContentLogic extends Logic<
  Dependencies,
  Record<string, never>
> {
  constructor(deps: Dependencies) {
    super({ deps, initialState: {} });
  }

  execute<T>(params: {
    urls: string[];
    hasLocalItems?: boolean;
    userId: string | null;
    signal: AbortSignal;
    run: () => Promise<T>;
  }): Effect.Effect<T, unknown> {
    return Effect.gen({ self: this }, function* () {
      const urls: string[] = [];
      const unique = new Set(params.urls);
      if (!this.deps.responseTape.isReplayingProviderResponses()) {
        let ownKeys: boolean | undefined;
        for (const url of unique) {
          const type = detectContentType(url);
          if (!isContentApiContentType(type) || !this.deps.usesGarden(type))
            continue;
          const userId = params.userId;
          if (userId && (type === "twitter" || type === "twitterProfile")) {
            // Let the individual X save report credential failures in a batch.
            // Never route it to the managed account after a failed lookup.
            ownKeys ??= yield* this.deps
              .hasOwnXKeys(userId)
              .pipe(
                Effect.catch((error) =>
                  params.hasLocalItems || unique.size > 1
                    ? Effect.succeed(true)
                    : Effect.fail(error),
                ),
              );
            if (ownKeys) continue;
          }
          urls.push(url);
        }
      }
      const runLocally = () =>
        Effect.tryPromise({
          try: () => params.run(),
          catch: (error) => error,
        });
      if (urls.length === 0) return yield* runLocally();
      // In a mixed save, the managed items can fail individually while
      // the local items still use their own provider.
      const mixed = params.hasLocalItems || unique.size > urls.length;
      const credential = yield* Effect.tryPromise({
        try: () => this.deps.readCredential(),
        catch: (error) => error,
      });
      if (!credential) {
        if (mixed) return yield* runLocally();
        return yield* Effect.fail(new MemexGardenNotConnectedError());
      }
      // One URL that memex.garden cannot fetch must not fail the others of
      // a batch: its own save then fails on the missing answers.
      const fetched = yield* Effect.forEach(
        urls,
        (url) =>
          Effect.exit(
            Effect.tryPromise({
              try: (effectSignal) =>
                this.deps.requestContent(
                  credential,
                  url,
                  combineSignals(params.signal, effectSignal),
                ),
              catch: (error) => error,
            }),
          ),
        { concurrency: "unbounded" },
      );
      const contents = fetched.flatMap((result) =>
        Exit.isSuccess(result) ? [result.value] : [],
      );
      const firstFailure = fetched.find((result) => Exit.isFailure(result));
      if (contents.length === 0 && firstFailure) {
        if (mixed && !params.signal.aborted) return yield* runLocally();
        return yield* Effect.fail(Cause.squash(firstFailure.cause));
      }
      const managedModes: ReplayRecording["managedModes"] = {};
      for (const content of contents) {
        for (const response of content.providerResponses)
          managedModes[response.operation] = content.providerMode;
      }
      return yield* Effect.tryPromise({
        try: () =>
          this.deps.responseTape.replayProviderResponses(
            {
              providerMode: contents[0].providerMode,
              managedModes,
              responses: contents.flatMap(
                (content) => content.providerResponses,
              ),
            },
            params.run,
          ),
        catch: (error) => error,
      });
    });
  }
}
