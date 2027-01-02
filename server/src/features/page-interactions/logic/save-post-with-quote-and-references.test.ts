/**
 * The reply of a save that has saved references and a quoted post, on the test
 * server. LinkedIn is a double that sends recorded pages. The quoted post on
 * LinkedIn is not recorded, so its address gives another recorded post.
 *
 * Posts of public sites have one row for all accounts, also after a test. So
 * each post here has an ID of its own, also in the recorded pages.
 */
import { randomInt, randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createBackendWorkflows } from "../../core/live/workflows";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createTestWorkOwnership } from "../../core/tests/test-work-ownership";
import {
  LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
  loadLinkedInShawnChauhanNoQuoteHtmlFixture,
  loadLinkedInXuelaiRobinWangQuoteHtmlFixture,
} from "../../linkedIn/testing/fixtures";
import nasaCapture from "../../twitter/testing/captures/x-api-post-1254848053070135297.json";
import jackCapture from "../../twitter/testing/captures/x-oembed-post-20.json";
import videoCapture from "../../youtube/testing/youtube-video-info-DIa0MYJzM5I-response.json";
import { saveContentEntity } from "./save-content-entity-logic";

const video = {
  type: "youtube",
  external_id: videoCapture.id,
  url: `https://www.youtube.com/watch?v=${videoCapture.id}`,
  title: videoCapture.title,
};
const jackText = /<p[^>]*>(.*?)<\/p>/.exec(jackCapture.response.body.html)![1];

/** An ID as long as the ones of LinkedIn and X, for a post of one test only. */
const newPostId = () =>
  `7${randomInt(1e9).toString().padStart(9, "0")}${randomInt(1e9).toString().padStart(9, "0")}`;

/** The recorded page with another ID for its own post. */
function withPostId(html: string, id: string) {
  const [, recordedId] = /"@id":"[^"]*-activity-(\d+)-/.exec(html)!;
  return html.replaceAll(recordedId, id);
}

async function openBackend() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  return backend;
}

/** Saves a post that has the video as a new reference. */
async function savePost(
  backend: TestBackend,
  data: { type: string; url: string },
  quoteShare = newPostId(),
) {
  const { id: userId } = await backend.createUser();
  const testServices = createTestBackendServices();
  const [linkedInPostId = ""] = /(?<=activity-)\d+/.exec(data.url) ?? [];
  const linkedInQuoteId = newPostId();
  const services = {
    ...testServices,
    workOwnership: createTestWorkOwnership(),
    linkedIn: Object.assign(testServices.linkedIn, {
      fetchPublicPostHtmlEffect: (url: string) =>
        Effect.sync(() =>
          url === data.url
            ? withPostId(
                loadLinkedInXuelaiRobinWangQuoteHtmlFixture()
                  .replaceAll("7474739366062448640", quoteShare)
                  .replaceAll("7474903466709131264", newPostId()),
                linkedInPostId,
              )
            : withPostId(
                loadLinkedInShawnChauhanNoQuoteHtmlFixture().replaceAll(
                  "7475148172114284544",
                  quoteShare,
                ),
                linkedInQuoteId,
              ),
        ),
    }),
  };
  const { db, storage } = setupDatabaseDeps({ services });
  const context = {
    db,
    services,
    getServerTimestamp: Date.now,
    storage,
  } as unknown as Parameters<typeof createBackendWorkflows>[0];
  const tasks: Promise<unknown>[] = [];
  const deps = {
    ...context,
    ...createBackendWorkflows(context),
    userId,
    // The enrichment after the save is not part of these tests.
    invokeRegisteredFunction: async () => ({ success: true, entity: {} }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void tasks.push(promise),
    },
  } as unknown as FunctionHandlerDeps;
  const saved = await saveContentEntity(
    {
      data,
      unsavedReferences: [
        {
          clientReferenceId: randomUUID(),
          entity: video,
          skipFetchHydration: true,
        },
      ],
      skipBilling: true,
      skipEnrichmentScheduling: true,
    } as never,
    deps,
  );
  // Waits for the work after the response of the save.
  while (tasks.length) await Promise.all(tasks.splice(0));
  return saved;
}

/** The stored rows of the reply, in its order. */
async function readRows(
  backend: TestBackend,
  { entities = [] }: { entities?: { id: string }[] },
) {
  const { rows } = await backend.db.query<{
    id: string;
    type: string;
    title: string | null;
    text: string | null;
    quote: string | null;
  }>(
    `select id, type, metadata->>'title' as title, metadata->>'text' as text,
            coalesce(metadata->>'quote_post', metadata->>'quote_tweet') as quote
       from public.content_entities where id = any($1)`,
    [entities.map(({ id }) => id)],
  );
  return entities.map(({ id }) => rows.find((row) => row.id === id));
}

test("returns the saved reference and the quote of a new LinkedIn post", async () => {
  const backend = await openBackend();
  const quoteShare = newPostId();
  const saved = await savePost(
    backend,
    {
      type: "linkedin",
      url: LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL.replace(
        /activity-\d+/,
        `activity-${newPostId()}`,
      ),
    },
    quoteShare,
  );

  const [post, reference, quoted, ...others] = await readRows(backend, saved);
  expect(post).toMatchObject({ type: "linkedin", quote: quoted?.id });
  expect(reference).toMatchObject({ type: "youtube", title: video.title });
  expect(quoted).toMatchObject({ type: "linkedin", quote: null });
  expect(quoted?.text).toBeTruthy();
  expect(post?.id).not.toBe(quoted?.id);
  const alias = await backend.db.query(
    "select content_id from public.content_identity_aliases where alias_key=$1",
    ["linkedin:share:" + quoteShare],
  );
  expect(alias.rows).toEqual([{ content_id: quoted!.id }]);
  expect(others).toEqual([]);
}, 60_000);

test("returns the saved reference and the quote of a stored X post", async () => {
  const backend = await openBackend();
  const [quotedId, postId] = [randomUUID(), randomUUID()];
  const externalId = newPostId();
  const { text } = JSON.parse(nasaCapture.outcome.body).data;
  await backend.db.query(
    `insert into public.content_entities
       (id, type, external_id, lifecycle_status, metadata)
     values ($1, 'twitter', $2, 'enrichment-done', $3),
            ($4, 'twitter', $5, 'enrichment-done', $6)`,
    [
      quotedId,
      newPostId(),
      { text: jackText },
      postId,
      externalId,
      {
        text,
        links: [{ kind: "link", expanded_url: video.url }],
        quote_tweet: quotedId,
      },
    ],
  );

  const saved = await savePost(backend, {
    type: "twitter",
    url: `https://x.com/NASA/status/${externalId}`,
  });

  expect(await readRows(backend, saved)).toMatchObject([
    { id: postId, text, quote: quotedId },
    { type: "youtube", title: video.title },
    { id: quotedId, text: jackText },
  ]);
}, 60_000);
