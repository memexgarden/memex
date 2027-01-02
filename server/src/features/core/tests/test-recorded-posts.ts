import { expect } from "vitest";
import type { TestBackend, TestUser } from "./api";

/** The part of a recorded X API answer that a saved post keeps. */
type RecordedTweet = { rest_id: string; legacy: { full_text: string } };
type RecordedQuote = RecordedTweet & {
  quoted_status_result: { result: RecordedTweet };
};

export const readRecordedPost = ({ rest_id, legacy }: RecordedTweet) => ({
  external_id: rest_id,
  text: legacy.full_text,
});

/**
 * Saves and indexes a post through the real save function, without a read of
 * X. Users share the stored post of an ID, and test files run at the same
 * time, so each file saves a recording that no other file uses. The save
 * fetches each page that `links` names, so an offline test takes a recording
 * without web links.
 */
export async function saveRecordedPost(
  backend: TestBackend,
  user: TestUser,
  post: { external_id: string; text: string; quote_tweet?: string },
): Promise<string> {
  const saved = await backend.callFunction<{ entity: { id: string } }>(
    "save-content-entity",
    {
      as: user,
      body: {
        data: { type: "twitter", ...post },
        skipFetchHydration: true,
        waitForIndexing: true,
      },
    },
  );
  expect(saved.status, JSON.stringify(saved.body).slice(0, 400)).toBe(200);
  expect(saved.body.entity.id).toBeTruthy();
  return saved.body.entity.id;
}

/** Saves the quoted post first, as a post with a link to it needs. */
export async function saveRecordedQuote(
  backend: TestBackend,
  user: TestUser,
  quote: RecordedQuote,
) {
  const originalId = await saveRecordedPost(
    backend,
    user,
    readRecordedPost(quote.quoted_status_result.result),
  );
  const quoteId = await saveRecordedPost(backend, user, {
    ...readRecordedPost(quote),
    quote_tweet: originalId,
  });
  return { originalId, quoteId };
}
