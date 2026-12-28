import type { Browser } from "@e2e-dev/web";
import type { ExtensionHarness } from "./helpers.ts";
import transcript from "../../../server/src/features/twitter/testing/tweet-2033205282717741395.cloudflare-transcription.json";
import { marketingPost } from "../../../client/src/features/landing-page/utils/preview-pages-social.ts";
import { photo, video } from "../fake-openrouter/x-post.ts";
import {
  gatewayJson,
  namespaceEnvironment,
  signInExtensionTestAccountToken,
} from "./fixture-gateway.ts";
import type { ExtensionTestUser } from "./fixture-types.ts";
import type { ExtensionNamespace } from "./namespace.ts";

// X's app redirects signed-out visitors from both media paths to the post.
// Load X's own document without its client bundle for just this navigation.
// The post itself and the unrelated page open with all scripts enabled.
export async function openMediaUrl(
  browser: Browser,
  extension: ExtensionHarness,
  url: string,
) {
  await browser.route(url, async (route) => {
    const page = await route.fetch();
    if (
      page.status !== 200 ||
      !page.headers["content-type"]?.includes("text/html")
    ) {
      throw new Error(`X media page unavailable (HTTP ${page.status})`);
    }
    await route.fulfill({
      status: page.status,
      contentType: page.headers["content-type"],
      headers: { "content-security-policy": "script-src 'none'" },
      body: await page.body(),
    });
  });
  try {
    await extension.openWebsite(browser, url);
  } finally {
    await browser.unroute(url);
  }
}

export function xPostUrls(kind: "photo" | "video") {
  const post = kind === "photo" ? photo : video;
  const id = post.rest_id;
  const postUrl = `https://x.com/${post.core.user_results.result.core.screen_name}/status/${id}`;
  const mediaUrl = `${postUrl}/${kind}/1`;
  const otherUrl = `https://x.com/i/status/${marketingPost.external_id}`;
  const sourceText = post.legacy.full_text.slice(0, 12);
  return { id, postUrl, mediaUrl, otherUrl, sourceText };
}

// The video already has a transcript. Only the chat and its links are new.
export async function saveTranscribedPost(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
) {
  const env = await namespaceEnvironment(namespace);
  const token = await signInExtensionTestAccountToken(namespace, env, user);
  const media = video.legacy.extended_entities.media[0];
  const mp4 = media.video_info.variants.find(
    (variant) => variant.content_type === "video/mp4",
  )!;
  await gatewayJson(namespace, "/api/v1/functions/save-content-entity", {
    method: "POST",
    headers: {
      "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      data: {
        type: "twitter",
        external_id: video.rest_id,
        text: video.legacy.full_text,
        author_handle: video.core.user_results.result.core.screen_name,
        author_name: video.core.user_results.result.core.name,
        author_id: video.core.user_results.result.rest_id,
        published_at: Date.parse(video.legacy.created_at),
        media: [
          {
            type: "video",
            original_url: mp4.url,
            transcript: {
              en: transcript.segments.map(
                ({ start, end, text, speakerId }) => ({
                  offset: start,
                  duration: end - start,
                  text,
                  speakerId,
                }),
              ),
            },
          },
        ],
      },
      skipFetchHydration: true,
      waitForEnrichment: true,
    }),
    operation: "Save the recorded video post with its transcript",
  });
}
