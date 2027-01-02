import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";
import { SocialContentProviderError } from "./provider-config";
import { youtubeVideoIdFromUrl } from "./payload-helpers";

const YOUTUBE_AUDIO_DOWNLOAD_COUNTRY = "US";

export function operationInput(
  operation: MemexSocialOperation,
  input: Record<string, string>,
): { path: string; query: Record<string, string> } {
  switch (operation) {
    case "youtube-video":
      return { path: "/v1/youtube/video", query: { url: input.url } };
    case "youtube-transcript":
      return {
        path: "/v1/youtube/video/transcript",
        query: { url: input.url, language: input.language },
      };
    case "youtube-channel":
      return {
        path: "/v1/youtube/channel",
        query: input,
      };
    case "youtube-audio":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "youtube-channel-search":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "youtube-channel-videos":
      return {
        path: "/v1/youtube/channel/videos",
        query: input,
      };
    case "substack-publication-search":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "x-post":
      return { path: "/v1/twitter/tweet", query: { url: input.url } };
    case "x-profile":
      return {
        path: "/v1/twitter/profile",
        query: { handle: input.handle },
      };
    case "x-authenticated-profile":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "instagram-post":
      return { path: "/v1/instagram/post", query: { url: input.url } };
    case "instagram-profile":
      return {
        path: "/v1/instagram/profile",
        query: { handle: input.handle },
      };
    case "tiktok-post":
      return { path: "/v1/tiktok/post", query: { url: input.url } };
    case "facebook-post":
      return { path: "/v1/facebook/post", query: { url: input.url } };
    case "linkedin-post":
      return { path: "/v1/linkedin/post", query: { url: input.url } };
    case "linkedin-company":
      return { path: "/v1/linkedin/company", query: { url: input.url } };
    case "linkedin-profile":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "rumble-video":
    case "rumble-channel":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: `SocialCrawl does not support ${operation}`,
      });
    case "reddit-post":
      return { path: "/v1/reddit/post", query: { url: input.url } };
    case "reddit-comments":
      return {
        path: "/v1/reddit/post/comments",
        query: { url: input.url },
      };
    case "reddit-subreddit":
      return {
        path: "/v1/reddit/subreddit/details",
        query: { subreddit: input.subreddit },
      };
    case "web-json":
      return {
        path: "/v1/web/scrape",
        query: {
          url: input.url,
          formats: "html",
          only_main_content: "false",
        },
      };
  }
}

type MemexProviderRequest = {
  path: string;
  method: "GET" | "POST";
  query?: Record<string, string | undefined>;
  body?: Record<string, string>;
};

function requiredInput(
  operation: MemexSocialOperation,
  name: string,
  value: string | undefined,
): string {
  if (!value?.trim()) {
    throw new SocialContentProviderError({
      code: "invalid_response",
      message: `${operation} requires ${name}`,
    });
  }
  return value.trim();
}

function idFromUrl(value: string, segment: string): string | undefined {
  try {
    const parts = new URL(value).pathname.split("/").filter(Boolean);
    const markerIndex = parts.indexOf(segment);
    return markerIndex >= 0 ? parts[markerIndex + 1] : undefined;
  } catch {
    return undefined;
  }
}

export const socialApiPaths = {
  "youtube-video": "/v1/youtube/videos/details",
  "youtube-transcript": "/v1/youtube/videos/transcript",
  "youtube-audio": "/v1/youtube/videos/download",
  "youtube-channel": "/v1/youtube/channels/details",
  "youtube-channel-videos": "/v1/youtube/channels/videos",
  "youtube-channel-search": "/v1/youtube/channels/search",
  "substack-publication-search": "/v1/substack/publications/search",
  "x-post": "/v1/twitter/tweet",
  "x-profile": "/v1/twitter/profile",
  "x-authenticated-profile": "/v1/twitter/authenticated-profile",
  "instagram-post": "/v1/instagram/get-post",
  "instagram-profile": "/v1/instagram/profile",
  "rumble-video": "/v1/rumble/video",
  "rumble-channel": "/v1/rumble/channel",
  "tiktok-post": "/v1/tiktok/post-detail",
  "facebook-post": "/v1/facebook/post",
  "linkedin-post": "/v1/linkedin/post",
  "linkedin-company": "/v1/linkedin/company",
  "linkedin-profile": "/v1/linkedin/profile-html",
  "reddit-post": "/v1/reddit/post",
  "reddit-subreddit": "/v1/reddit/subreddit-info",
} satisfies Record<
  Exclude<MemexSocialOperation, "web-json" | "reddit-comments">,
  string
>;

export function memexProviderRequest(
  operation: MemexSocialOperation,
  input: Record<string, string>,
): MemexProviderRequest {
  switch (operation) {
    case "youtube-video":
    case "youtube-transcript": {
      const id = requiredInput(
        operation,
        "a YouTube video URL",
        youtubeVideoIdFromUrl(input.url),
      );
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          id,
          ...(operation === "youtube-transcript"
            ? { lang: input.language }
            : {}),
        },
      };
    }
    case "youtube-audio":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          id: requiredInput(
            operation,
            "a YouTube video URL",
            youtubeVideoIdFromUrl(input.url),
          ),
          // The stream links are made for the country of the
          // client that downloads them: the transcription service.
          cgeo: YOUTUBE_AUDIO_DOWNLOAD_COUNTRY,
        },
      };
    case "youtube-channel":
    case "youtube-channel-videos": {
      const channelId = input.channelId?.trim();
      const username = input.handle?.replace(/^@/, "").trim();
      if (!channelId && !username) {
        requiredInput(operation, "a YouTube channel id or handle", undefined);
      }
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          channelId,
          handle: username,
          ...(operation === "youtube-channel-videos"
            ? {
                sort: input.sort,
                continuationToken: input.continuationToken,
              }
            : {}),
        },
      };
    }
    case "youtube-channel-search":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          query: requiredInput(
            operation,
            "a YouTube channel search term",
            input.query,
          ),
        },
      };
    case "substack-publication-search":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          query: requiredInput(
            operation,
            "a Substack publication search term",
            input.query,
          ),
          page: input.page,
          limit: input.limit,
        },
      };
    case "x-post":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "an X post URL", input.url),
        },
      };
    case "x-profile":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          handle: input.handle?.replace(/^@/, ""),
          user_id: input.userId,
        },
      };
    case "x-authenticated-profile":
      return {
        path: socialApiPaths[operation],
        method: "GET",
      };
    case "instagram-post":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "an Instagram post URL", input.url),
        },
      };
    case "instagram-profile":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          username: requiredInput(
            operation,
            "an Instagram username",
            input.handle?.replace(/^@/, ""),
          ),
        },
      };
    case "rumble-video":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "a Rumble video URL", input.url),
        },
      };
    case "rumble-channel":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "a Rumble channel URL", input.url),
        },
      };
    case "tiktok-post":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          videoId: requiredInput(
            operation,
            "a TikTok video URL",
            idFromUrl(input.url, "video"),
          ),
        },
      };
    case "facebook-post":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          post_url: requiredInput(operation, "a Facebook post URL", input.url),
        },
      };
    case "linkedin-post":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "a LinkedIn post URL", input.url),
        },
      };
    case "linkedin-company":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(operation, "a LinkedIn company URL", input.url),
        },
      };
    case "linkedin-profile":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          url: requiredInput(
            operation,
            "a LinkedIn personal profile URL",
            input.url,
          ),
        },
      };
    case "reddit-post":
    case "reddit-comments":
      return {
        path: socialApiPaths["reddit-post"],
        method: "GET",
        query: {
          url: requiredInput(operation, "a Reddit post URL", input.url),
        },
      };
    case "reddit-subreddit":
      return {
        path: socialApiPaths[operation],
        method: "GET",
        query: {
          subreddit: requiredInput(
            operation,
            "a subreddit name",
            input.subreddit,
          ),
        },
      };
    case "web-json":
      throw new SocialContentProviderError({
        code: "unsupported_operation",
        message: "The Memex social provider does not support web-json",
      });
  }
}
