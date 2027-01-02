import imagePost from "../../../client/src/features/testing/fixtures/content-types/x-post-image.json";
import videoPost from "../../../server/src/features/twitter/testing/tweet-2033205282717741395.json";
import spokenPost from "../../../server/src/features/twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.json";
import { marketingPost } from "../../../client/src/features/landing-page/utils/preview-pages-social.ts";

export const photo = imagePost.twitterPayload.result.tweetResult.result;
export const video = videoPost.result.tweetResult.result;
// X answers with one level of quotes, so this post has no answer for its own.
const videoQuote = structuredClone(video.quoted_status_result.result);
Object.assign(videoQuote.legacy, {
  is_quote_status: false,
  quoted_status_id_str: undefined,
  quoted_status_permalink: undefined,
});
Object.assign(videoQuote, { quotedRefResult: undefined });
const posts = [
  photo,
  photo.quoted_status_result.result,
  video,
  videoQuote,
  spokenPost.result.tweetResult.result,
];

export function answerXPost(request: Request): Response {
  const url = new URL(request.url);
  const author = {
    username: marketingPost.author_handle,
    name: marketingPost.author_name,
    profile_image_url: "https://pbs.twimg.com/profile_images/pmitu.jpg",
  };
  if (request.method === "GET" && url.pathname === "/v1/twitter/tweet") {
    const target = url.searchParams.get("url");
    const twitter = posts.find(
      (post) => target === `https://x.com/i/status/${post.rest_id}`,
    );
    if (twitter) return Response.json({ twitter });
    // The two failure-message scenarios need a rejected save.
    if (target === "https://x.com/i/status/2131079724319506701") {
      return Response.error();
    }
    if (target === `https://x.com/i/status/${marketingPost.external_id}`) {
      return Response.json({
        post: {
          id: marketingPost.external_id,
          text: marketingPost.text,
          published_at: new Date(marketingPost.published_at).toISOString(),
          author,
        },
      });
    }
  }
  if (request.method === "GET" && url.pathname === "/v1/twitter/profile") {
    const handle = url.searchParams.get("handle")?.toLowerCase();
    if (handle === author.username) return Response.json({ profile: author });
    for (const post of posts) {
      const { core, avatar } = post.core.user_results.result;
      if (handle === core.screen_name.toLowerCase()) {
        return Response.json({
          profile: {
            username: core.screen_name,
            name: core.name,
            profile_image_url: avatar.image_url,
          },
        });
      }
    }
  }
  console.error(`[fake-openrouter] No recording for ${request.method} ${url}`);
  return Response.error();
}
