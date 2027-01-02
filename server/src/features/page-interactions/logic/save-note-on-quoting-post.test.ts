/**
 * A note on a post that is not saved yet and quotes another post. The note
 * needs its own post only. The quoted post follows in the background.
 *
 * X and LinkedIn are doubles here. Posts of public sites have one row for all
 * accounts, so each test has posts of its own.
 */
import { randomInt, randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test, vi } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createBackendWorkflows } from "../../core/live/workflows";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createTestWorkOwnership } from "../../core/tests/test-work-ownership";
import { saveContentEntity } from "./save-content-entity-logic";

const TIMEOUT_MS = 60_000;
const newPostId = () =>
  `7${randomInt(1e9).toString().padStart(9, "0")}${randomInt(1e9).toString().padStart(9, "0")}`;
const linkedInUrl = (id: string) =>
  `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`;

const sites = {
  twitter: {
    url: (id: string) => `https://x.com/i/status/${id}`,
    externalId: (id: string) => id,
    quoteField: "quote_tweet",
  },
  linkedin: {
    url: linkedInUrl,
    externalId: (id: string) => `linkedIn:${linkedInUrl(id)}`,
    quoteField: "quote_post",
  },
} as const;
type Site = keyof typeof sites;
const siteNames = Object.keys(sites) as Site[];

async function setup(type: Site, media: object[] = []) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const site = sites[type];
  const [postId, quoteId] = [newPostId(), newPostId()];
  const { id: userId } = await backend.createUser();
  const quote = {
    requests: 0,
    /** Answers for the quoted post. A test can hold them or let them fail. */
    answer: async (_request: number) => {},
  };
  const loadPost = (id: string) =>
    Effect.gen(function* () {
      if (id === quoteId) {
        quote.requests += 1;
        const request = quote.requests;
        yield* Effect.tryPromise({
          try: () => quote.answer(request),
          catch: (error) => error,
        });
      }
      return {
        type,
        external_id: site.externalId(id),
        url: site.url(id),
        text: id === quoteId ? "The quoted post" : "The post of the note",
        author_name: "Ada",
        media: id === quoteId ? [] : media,
      };
    });
  const services = {
    ...createTestBackendServices(),
    workOwnership: createTestWorkOwnership(),
  };
  const { db, storage } = setupDatabaseDeps({ services });
  const context = {
    db,
    services,
    getServerTimestamp: Date.now,
    storage,
  } as unknown as Parameters<typeof createBackendWorkflows>[0];
  const workflows = createBackendWorkflows(context);
  const tasks: Promise<unknown>[] = [];
  const deps = {
    ...context,
    ...workflows,
    socialSaveWorkflow: Object.assign(
      Object.create(workflows.socialSaveWorkflow as object),
      {
        getTweetSaveData: (id: string) =>
          Effect.map(loadPost(id), (entity) => ({
            entity,
            ...(id === postId ? { quotedTweetExternalId: quoteId } : {}),
          })),
        getLinkedInPostSaveData: (url: string) => {
          const id = /\d{10,}/.exec(url)![0];
          return Effect.map(loadPost(id), (entity) => ({
            entity,
            ...(id === postId ? { quotedPostUrl: linkedInUrl(quoteId) } : {}),
          }));
        },
      },
    ),
    userId,
    // The processing after the save is not part of these tests.
    invokeRegisteredFunction: async () => ({ success: true, entity: {} }),
    backgroundTaskTracker: {
      track: ({ promise }: { promise: Promise<unknown> }) =>
        void tasks.push(promise),
    },
  } as unknown as FunctionHandlerDeps;
  const save = (payload: object) =>
    withExpectedConsoleCalls({
      expectations: [
        { method: "warn", messageMatches: /./, minCalls: 0 },
        { method: "error", messageMatches: /./, minCalls: 0 },
      ],
      run: () =>
        saveContentEntity(
          { skipBilling: true, ...payload } as never,
          deps,
        ) as Promise<{ entity: { id: string }; entities: { id: string }[] }>,
    });
  const page = {
    id: randomUUID(),
    type,
    external_id: site.externalId(postId),
    url: site.url(postId),
  };
  const noteId = randomUUID();
  const readPost = async (id: string) =>
    (
      await backend.db.query<{
        id: string;
        text: string;
        quote: string | null;
        in_library: boolean;
        notes: string[];
      }>(
        `select c.id, c.metadata->>'text' as text, c.metadata->>$3 as quote,
                exists (select 1 from public.user_content_entities l
                         where l.content_id = c.id and l.user_id = $2) as in_library,
                array(select r.source_id::text from public.content_entities_relationships r
                        join public.content_entities n on n.id = r.source_id
                       where r.target_id = c.id and n.type = 'annotation') as notes
           from public.content_entities c where c.external_id = $1`,
        [site.externalId(id), userId, site.quoteField],
      )
    ).rows[0];
  return {
    quote,
    noteId,
    saveNote: () =>
      save({
        data: {
          id: noteId,
          type: "annotation",
          text: "My note",
          content: {
            type: "doc",
            content: [
              { type: "memex-reference", attrs: { contentId: page.id } },
              {
                type: "paragraph",
                content: [{ type: "text", text: "My note" }],
              },
            ],
          },
          tag_ids: [],
        },
        relatedContentIds: [page.id],
        sourcePage: { contentId: page.id, externalId: page.external_id },
        unsavedReferences: [{ clientReferenceId: page.id, entity: page }],
        skipEnrichmentScheduling: true,
      }),
    savePost: (options?: object) =>
      save({ data: { type, url: page.url }, ...options }),
    failTranscriptions: () =>
      backend.db.query(
        `update public.content_processing_requests
            set overall_status = 'failed', enrichment_status = 'failed'
          where user_id = $1 and source = 'media-transcription'`,
        [userId],
      ),
    readPost: () => readPost(postId),
    readQuote: () => readPost(quoteId),
    finish: async () => {
      while (tasks.length) await Promise.allSettled(tasks.splice(0));
    },
  };
}

for (const type of siteNames) {
  test(
    `saves a note on a new ${type} post while its quoted post still loads`,
    async () => {
      const post = await setup(type);
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      onTestFinished(() => release());
      post.quote.answer = () => held;

      await post.saveNote();

      expect(await post.readPost()).toMatchObject({
        in_library: true,
        notes: [post.noteId],
      });
      expect(await post.readQuote()).toBeUndefined();

      release();
      await post.finish();
      const quoted = await post.readQuote();
      expect(quoted).toMatchObject({
        text: "The quoted post",
        in_library: false,
        notes: [],
      });
      expect(await post.readPost()).toMatchObject({
        quote: quoted!.id,
        notes: [post.noteId],
      });
    },
    TIMEOUT_MS,
  );

  test(
    `tries the quoted ${type} post again after the note is saved`,
    async () => {
      const post = await setup(type);
      post.quote.answer = async (request) => {
        if (request === 1) throw new Error("The site does not answer");
      };

      await post.saveNote();
      await post.finish();

      const quoted = await post.readQuote();
      expect(quoted).toMatchObject({ text: "The quoted post" });
      expect(await post.readPost()).toMatchObject({
        quote: quoted!.id,
        notes: [post.noteId],
      });
      expect(post.quote.requests).toBe(2);
    },
    TIMEOUT_MS,
  );

  test(
    `a ${type} post that is saved alone waits for its quoted post`,
    async () => {
      const post = await setup(type);

      const { entity, entities } = await post.savePost();

      const quoted = await post.readQuote();
      expect(quoted).toMatchObject({ text: "The quoted post" });
      expect(entity).toMatchObject({ [sites[type].quoteField]: quoted!.id });
      expect(entities.map(({ id }) => id)).toContain(quoted!.id);
      expect(await post.readPost()).toMatchObject({
        quote: quoted!.id,
        in_library: true,
      });
      await post.finish();
    },
    TIMEOUT_MS,
  );

  test(
    `keeps a ${type} post that is saved alone when its quoted post fails`,
    async () => {
      const post = await setup(type);
      post.quote.answer = async () => {
        throw new Error("The quoted post is gone");
      };

      await expect(post.savePost()).rejects.toThrow("The quoted post is gone");

      expect(await post.readPost()).toMatchObject({
        text: "The post of the note",
        in_library: true,
      });
      await post.finish();

      // A note finds the stored post and does not need the quoted post.
      await post.saveNote();
      expect(await post.readPost()).toMatchObject({ notes: [post.noteId] });
      await post.finish();
    },
    TIMEOUT_MS,
  );
}

test(
  "saves a note on a long X video that is stored while its transcription still runs",
  async () => {
    const post = await setup("twitter", [
      {
        type: "video",
        original_url: "https://video.twimg.com/garden.mp4",
        duration_ms: 12 * 60_000,
      },
    ]);
    // Another account saved the post, and the video has no transcript yet.
    await post.savePost({ skipUserLibrary: true });

    const saving = post.saveNote();
    onTestFinished(async () => {
      await post.failTranscriptions();
      await Promise.allSettled([saving]);
      await post.finish();
    });
    await vi.waitFor(
      async () =>
        expect(await post.readPost()).toMatchObject({
          in_library: true,
          notes: [post.noteId],
        }),
      { timeout: 10_000, interval: 250 },
    );

    await post.failTranscriptions();
    await saving;
  },
  TIMEOUT_MS,
);
