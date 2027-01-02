import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import { isOnboardingRedditUrl } from "@app/common/features/core/utils/onboarding/onboarding-tutorial-urls";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { isMemexTutorialPage } from "@/features/core/utils/memex-url-utils";
import type { RedditHttpServiceInterface } from "../types";

const REDDIT_ORIGIN = "https://www.reddit.com";

/** What a save shows in the app. */
export interface RedditSaveUi {
  events: EventEmitter<ExtUIEvent>;
  cacheEntities(entities: ContentEntity[]): void;
}

export type RedditSaveDeps = Pick<
  ContentScriptServicesDeps,
  "bgModules" | "readSaveAccount"
> & { redditHttp: RedditHttpServiceInterface };

interface RedditPostSave {
  deps: RedditSaveDeps;
  /** Runs when the app is there, which can be later than the save. */
  tellUi(tell: (ui: RedditSaveUi) => void): void;
  /** As Reddit writes it: relative or absolute. */
  permalink: string;
  /** Aborts when the button leaves the page. */
  buttonGone: AbortSignal;
}

function ensureAbsoluteRedditPermalink(permalink: string): string {
  try {
    return new URL(permalink, REDDIT_ORIGIN).toString();
  } catch {
    return permalink;
  }
}

/**
 * Saves a post for the button of Memex. It finishes also after the button
 * leaves the page. Its notification stays at "saving" until this shows the
 * result.
 */
export function saveRedditPostEffect({
  deps,
  tellUi,
  permalink,
  buttonGone,
}: RedditPostSave): Effect.Effect<void, unknown> {
  const url = ensureAbsoluteRedditPermalink(permalink);
  const saveRequest = { id: generateUUID(), url };
  const emit = (event: ExtUIEvent) =>
    tellUi(({ events }) => events.emitDetached(event));
  return Effect.uninterruptible(
    Effect.gen(function* () {
      emit({
        type: "showSaveNotification",
        notificationType: "reddit",
        status: "saving",
        saveRequest,
      });
      const account = yield* deps.readSaveAccount();
      const entity = yield* savePostEntityEffect(deps, url, account.userId);
      const isSameAccount = yield* account.requireSame().pipe(
        Effect.as(true),
        Effect.catch(() => Effect.succeed(false)),
      );
      yield* Effect.try({
        try: () => {
          if (isSameAccount) {
            tellUi(({ cacheEntities }) => cacheEntities([entity]));
          }
          emit({
            type: "showSaveNotification",
            notificationType: "reddit",
            status: "success",
            saveRequest: { ...saveRequest, entity },
          });
          if (!isSameAccount) return;
          if (isOnboardingRedditUrl(url)) {
            emit({
              type: "onboarding_completeSubsteps",
              substepIds: ["save-reddit-feed-post"],
            });
          }
          if (!buttonGone.aborted && isMemexPage()) {
            emit({ type: "sidebarOpen", tab: "search", forceOpen: true });
          }
        },
        catch: (error) => error,
      });
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: { context: "reddit:save-post", errorClass: "yellow" },
          });
          emit({
            type: "showSaveNotification",
            notificationType: "reddit",
            status: "error",
            saveRequest,
          });
        }),
      ),
    ),
  );
}

function isMemexPage(): boolean {
  const { hostname, href, pathname } = window.location;
  return (
    hostname.includes("memex.garden") ||
    pathname.includes("/dashboard") ||
    isMemexTutorialPage(href)
  );
}

function savePostEntityEffect(
  { bgModules: { pageInteractions }, redditHttp }: RedditSaveDeps,
  permalink: string,
  userId: string | undefined,
): Effect.Effect<ContentEntity, unknown> {
  const readSavedPost = () =>
    Effect.tryPromise({
      try: () =>
        pageInteractions.getContentInfoByExternalId({
          externalId: getContentIdForUrl(permalink),
        }),
      catch: (error) => error,
    });
  return Effect.gen(function* () {
    const { page } = yield* readSavedPost();
    if (page) {
      const { page: currentPage } = yield* readSavedPost();
      return (
        currentPage ?? (yield* Effect.fail(new Error("Reddit post not found")))
      );
    }
    const post = window.location.hostname.includes("reddit.com")
      ? yield* redditHttp
          .getPostDataByPermalink(permalink)
          .pipe(Effect.catch(() => Effect.succeed(null)))
      : null;
    return yield* Effect.tryPromise({
      try: () =>
        pageInteractions.createPageFromData({
          data: { ...(post as ContentEntity), url: permalink },
          ...(userId !== undefined && { expectedUserId: userId }),
        }),
      catch: (error) => error,
    });
  });
}
