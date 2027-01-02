import { Effect } from "effect";
import { expect, it } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import type { RedditContentEntity } from "@app/common/features/page-interactions/types";
import {
  holdCloudCalls,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { createSessionAccountReader } from "@/features/core/utils/save-account";
import { saveRedditPostEffect } from "./reddit-post-save";

const PERMALINK = "https://www.reddit.com/r/memex/comments/abc123/post/";

/** Reddit with the real background. Only Reddit and the cloud are doubles. */
async function openReddit() {
  const app = await setupSharedReadApp();
  const page = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  page.happyDOM.setURL("https://www.reddit.com/r/memex/");
  const saves = holdCloudCalls<{ data: { url: string } }>(
    app.cloud,
    "save-content-entity",
  );
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<RedditContentEntity>();
  const redditHttp = {
    getPostDataByPermalink: () =>
      Effect.promise(() => {
        asked.resolve();
        return answer.promise;
      }),
  };
  return {
    ...app,
    saves,
    redditHttp,
    asked: asked.promise,
    answer: () =>
      answer.resolve({
        type: "reddit",
        title: "A post",
      } as RedditContentEntity),
    signInOtherAccount: async () => {
      await app.switchTo(app.second);
      app.globalLogic.acceptAuthenticatedUser(app.secondUser);
    },
    cachedPosts: () =>
      Object.values(app.globalLogic.state.contentEntities).filter(
        (entity) => entity.type === "reddit",
      ),
  };
}

type Reddit = Awaited<ReturnType<typeof openReddit>>;

function saveWithMemexButton({ bgModules, globalLogic, redditHttp }: Reddit) {
  return Effect.runPromise(
    saveRedditPostEffect({
      permalink: PERMALINK,
      buttonGone: new AbortController().signal,
      tellUi: (tell) =>
        tell({
          events: globalLogic.events,
          cacheEntities: (entities) =>
            globalLogic.addContentEntitiesToCache(entities),
        }),
      deps: {
        bgModules,
        readSaveAccount: createSessionAccountReader(bgModules.auth),
        redditHttp,
      },
    }).pipe(Effect.ignore),
  );
}

it("does not save a post for an account that signs in while Reddit answers", async () => {
  const reddit = await openReddit();
  const done = saveWithMemexButton(reddit);
  await reddit.asked;
  await reddit.signInOtherAccount();
  reddit.answer();
  // A wrong save would wait for its reply.
  await Promise.race([done, reddit.saves.next()]);

  expect(reddit.saves.calls).toEqual([]);
  expect(reddit.cachedPosts()).toEqual([]);
}, 30_000);

it("keeps a post of the library out of the cache of an account that signs in during its read", async () => {
  const reddit = await openReddit();
  const { rows } = await reddit.sql.query<{ id: string }>(
    "insert into public.content_entities(type,external_id,metadata) values ('reddit',$1,jsonb_build_object('url',$2::text)) returning id",
    [getContentIdForUrl(PERMALINK), PERMALINK],
  );
  await reddit.sql.query(
    "insert into public.user_content_entities(user_id,content_id,content_type) values ($1,$2,'reddit')",
    [reddit.first.user.id, rows[0].id],
  );
  // The save reads a post of the library two times.
  const firstRead = reddit.holdNext("user_content_entities");
  const done = saveWithMemexButton(reddit);
  await firstRead.reached;
  const lastRead = reddit.holdNext("user_content_entities");
  firstRead.release();
  await lastRead.reached;
  await reddit.signInOtherAccount();
  lastRead.release();
  await done;

  expect(reddit.cachedPosts()).toEqual([]);
}, 30_000);
