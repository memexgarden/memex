/**
 * What a reader learns when X no longer accepts their own X keys, on the
 * isolated backend. X, the models and the image servers are test doubles. The
 * post and its model answers are captured.
 */
import { randomUUID } from "node:crypto";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { mapSharedContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import type { TweetContentEntity } from "@app/common/features/page-interactions/types";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { savedContent } from "../../content-enrichment/logic/test-saved-content";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import {
  createTestTwitterBot,
  createXAccount,
} from "../../twitter-bot/utils/test-twitter-bot-backend";
import { nasaProfiles } from "../testing/nasa-profiles";

const KEYS_MESSAGE =
  "Your X API keys stopped working: Revoked. Update them in Settings.";
let backend: TestBackend;
const externalIds: string[] = [];

beforeAll(async () => {
  backend = await createTestBackend();
});

afterAll(async () => {
  await backend.db.query(
    "delete from public.content_entities where external_id = any($1)",
    [externalIds],
  );
  await backend.close();
});

function createXId() {
  const { id, handle } = createXAccount();
  externalIds.push(id, handle);
  return { id, handle };
}

/** The row of keys that X refused after they were saved. */
const storeRevokedKeys = (userId: string) =>
  backend.db.query(
    `insert into public.model_provider_credentials
       (user_id, provider, api_key_ciphertext, api_key_iv, status,
        invalidated_at, last_error_message)
     values ($1, 'x', 'AAAA', 'AAAA', 'invalid', now(), 'Revoked')`,
    [userId],
  );

it("tells the reader when their X keys keep a post from loading", async () => {
  const reader = await backend.createUser();
  await storeRevokedKeys(reader.id);
  const { id } = createXId();
  const { services, workflows } = createTestTwitterBot(backend);
  const requests: string[] = [];
  services.twitter.fetchTweet = (tweetId) => {
    requests.push(tweetId);
    return Effect.fail(new Error("Unexpected request to X"));
  };

  const error = await withExpectedConsoleCalls({
    expectations: [
      {
        method: "error",
        messageIncludes: "Error fetching tweet",
        minCalls: 1,
        maxCalls: 1,
      },
    ],
    run: () =>
      Effect.runPromise(
        Effect.flip(workflows.twitterWorkflow.fetchTweet(id, reader.id)),
      ),
  });

  expect(error).toMatchObject({ httpStatus: 400, message: KEYS_MESSAGE });
  expect(requests).toEqual([]);
});

it("says that the reader's X keys do not work and stores the other parts", async () => {
  const { id: externalId, handle } = createXId();
  const tweet = await savedContent.twitter();
  const { media, ...metadata } = tweet.metadata as TweetContentEntity;
  // The author is stored already, because these keys cannot read the profile.
  await backend.db.query(
    `insert into public.content_entities
       (id, type, external_id, metadata, lifecycle_status)
     values ($1, 'twitterProfile', $2, $3, 'indexing-done')`,
    [
      await mapSharedContentIdDeterministic({
        type: "twitterProfile",
        externalId: handle,
      }),
      handle,
      { ...nasaProfiles.twitterProfile.metadata, author_handle: handle },
    ],
  );
  const video = media.find((entry) => entry.type === "video");
  const thumbnail = { ...video!.thumbnail!, asset_id: randomUUID() };
  const item = await createEnrichment({
    backend,
    saved: {
      ...tweet,
      externalId,
      metadata: {
        ...metadata,
        author_handle: handle,
        // X gave no address for the second video, so it needs a new read of
        // the post. The first one is transcribed without that read.
        media: [...media, { type: "video", thumbnail }],
      },
    },
    faults: {},
  });
  const { rows } = await backend.db.query<{ user_id: string }>(
    "select user_id from public.content_entities where external_id = $1",
    [externalId],
  );
  await storeRevokedKeys(rows[0]!.user_id);

  expect(await item.enrich()).toMatchObject({
    status: "rejected",
    reason: { message: expect.stringContaining(KEYS_MESSAGE) },
  });

  expect(await item.storedResults()).toEqual({
    descriptions: 2,
    transcripts: 1,
    summaries: 1,
  });
  expect(item.reports()).toContain(
    "async-enrichment:twitter:refresh-transcript-sources",
  );
});
