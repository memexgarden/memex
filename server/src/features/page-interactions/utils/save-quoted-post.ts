import { Effect, Schedule } from "effect";
import { getReturnedContentEntityId } from "~/features/core/utils/get-returned-content-entity-id";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import { getSavedContentEntities } from "./get-saved-content-entities";
import type {
  ContentEntity,
  FunctionHandlerDeps,
} from "./save-content-entity-shared";
import type { QuotedPost } from "./save-content-hydration-types";

/** Three more tries, about 2, 10 and 50 seconds after the last one. */
const LATER_TRIES = Schedule.exponential("2 seconds", 5);

type QuotedPostSave = {
  quotedPost: QuotedPost;
  /** The stored post that quotes the other one. */
  contentEntityId: string;
  authUserId: string;
  deps: FunctionHandlerDeps;
};

export type SavedQuotedPost = {
  entities: ContentEntity[];
  /** What the quoting post has to name its quoted post. */
  link: { quote_post?: string };
};

/** Saves the quoted post of a stored post, and links it when nothing did. */
export function saveQuotedPost({
  quotedPost,
  contentEntityId,
  authUserId,
  deps,
}: QuotedPostSave): Effect.Effect<SavedQuotedPost, unknown> {
  return Effect.gen(function* () {
    const saved = yield* attempt(quotedPost.save);
    const entities = getSavedContentEntities(saved);
    const quotedId = getReturnedContentEntityId(saved.entity);
    if (!quotedPost.linkField || !quotedId) return { entities, link: {} };
    const link = { [quotedPost.linkField]: quotedId };
    yield* attemptWrite(() =>
      deps.storage.pageInteractions.updateContentEntity({
        userId: authUserId,
        contentEntityId,
        data: link,
      }),
    );
    return { entities, link };
  });
}

/**
 * The same for a post that only came along with a note. Nobody waits for the
 * quoted post and nothing sends it again, so it gets more tries here. Its own
 * processing request shows a failure.
 */
export function saveQuotedPostLater(
  params: QuotedPostSave,
): Effect.Effect<void> {
  return saveQuotedPost(params).pipe(
    Effect.retry({ times: 3, schedule: LATER_TRIES }),
    Effect.catch((error) =>
      Effect.sync(() =>
        params.deps.services.logger.warn("The quoted post was not saved", {
          contentEntityId: params.contentEntityId,
          error,
        }),
      ),
    ),
    Effect.asVoid,
  );
}
