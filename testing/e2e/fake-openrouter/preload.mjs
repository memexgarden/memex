import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordedSocialReply } from "./social-replies.ts";
import reddit from "../../../server/src/features/reddit/testing/reddit3-post-1n7e3n9-response.json" with { type: "json" };
import subreddit from "../../../server/src/features/reddit/testing/subreddit-about-pkms-response.json" with { type: "json" };
import {
  isPictureHost,
  isReplayHost,
  pictureFetch,
  recordedFetch,
} from "../page-recordings.ts";
// Preloaded into each process of an E2E namespace that can call OpenRouter.
// No request to OpenRouter, TypeSafe, the book search of Open Library or the
// recorded hosts leaves the computer: the fake answers it, whatever
// key it has. Extension tests also replay social provider requests.
import path from "node:path";
import process from "node:process";
import { startAgentServer } from "./agent-server.ts";
import { answerOpenRouter } from "./answer.ts";
import { answerOpenLibrary } from "./open-library.ts";
import { SOCIAL_REPLAY_ORIGIN } from "./key.ts";
import { replayRecordedPage } from "./recorded-page.ts";
import { answerTranscription } from "./transcription.ts";
import { answerXPost } from "./x-post.ts";
import { answerYoutubeVideo, recordedYoutubeReply } from "./youtube-video.ts";

replayRecordedPage({ pictures: true });

const liveFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const { hostname, origin, pathname } = new URL(
    input instanceof Request ? input.url : input,
  );
  // A note has its own write, also when its page is in the library already.
  if (
    /\/rpc\/(memex_save_(priced|user)_library_entry|save_annotation_with_relationships)$/.test(
      pathname,
    )
  ) {
    const body =
      typeof init?.body === "string"
        ? JSON.parse(init.body)
        : input instanceof Request
          ? await input.clone().json()
          : {};
    if (
      /^[a-f0-9-]{36}$/.test(body.p_user_id) &&
      existsSync(
        fileURLToPath(
          new URL("./library-offline-" + body.p_user_id, import.meta.url),
        ),
      )
    )
      return Response.error();
  }
  if (pathname.endsWith("/transcribe")) {
    return answerTranscription(new Request(input, init));
  }
  if (isPictureHost(hostname)) return pictureFetch();
  if (isReplayHost(hostname)) return recordedFetch(new Request(input, init));
  if (origin === SOCIAL_REPLAY_ORIGIN) {
    const query = new URL(input instanceof Request ? input.url : input)
      .searchParams;
    const youtube = recordedYoutubeReply(pathname, query);
    if (youtube) return youtube;
    if (pathname === "/v1/youtube/videos/details") {
      return answerYoutubeVideo(new Request(input, init));
    }
    // Adapt the recorded Reddit3 response to the managed provider envelope.
    if (
      pathname === "/v1/reddit/post" &&
      query.get("url")?.includes("/comments/1n7e3n9")
    )
      return Response.json({
        reddit: reddit.body.body.post,
        comments: reddit.body.body.post_comments,
      });
    if (
      pathname === "/v1/reddit/subreddit-info" &&
      query.get("subreddit")?.toLowerCase() === "pkms"
    )
      return Response.json({ subreddit: subreddit.body.data });
    // The same reply for a subreddit that the demo library does not have.
    if (
      pathname === "/v1/reddit/subreddit-info" &&
      query.get("subreddit")?.toLowerCase() === "supplements"
    )
      return Response.json({
        subreddit: {
          ...subreddit.body.data,
          id: "supplements",
          name: "t5_supplements",
          title: "Supplements",
          display_name: "Supplements",
          display_name_prefixed: "r/Supplements",
          url: "/r/Supplements/",
          public_description: "We compare the evidence for dietary products.",
          description: "We compare the evidence for dietary products.",
        },
      });
    return (
      recordedSocialReply(pathname, query) ??
      answerXPost(new Request(input, init))
    );
  }
  if (hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai")) {
    return answerOpenRouter(new Request(input, init));
  }
  if (hostname === "openlibrary.org") {
    return answerOpenLibrary(new Request(input, init));
  }
  if (hostname === "api.typesafe.ai") {
    throw new Error(
      "A test backend asks Jev through OpenRouter, not TypeSafe.",
    );
  }
  return liveFetch(input, init);
};

if (path.basename(process.argv[1] ?? "") === "provider-runtime.js") {
  process.env.PROVIDER_RUNTIME_OPENROUTER_BASE_URL = await startAgentServer();
}
