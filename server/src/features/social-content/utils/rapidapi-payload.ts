import {
  asArray,
  asNumber,
  asRecord,
  firstString,
  firstValue,
} from "./payload-helpers";
import { SocialContentProviderError } from "./provider-config";
import type { RapidApiOperation } from "./rapidapi";

export function youtubeChannelId(search: unknown, handle: string): string {
  const channels = asArray(firstValue(search, ["data", "items", "results"]));
  const match = channels.find(
    (row) =>
      firstString(row, ["channelHandle", "handle", "username"])
        ?.replace(/^@/, "")
        .toLowerCase() === handle.toLowerCase(),
  );
  const id = firstString(match, ["channelId", "channel_id", "id"]);
  if (!id || !/^UC[A-Za-z0-9_-]{20,}$/.test(id)) {
    throw new SocialContentProviderError({
      code: "not_found",
      message: "RapidAPI could not resolve the YouTube channel handle",
    });
  }
  return id;
}

function transcriptSegments(source: Record<string, unknown>) {
  return asArray(
    firstValue(source, ["transcript", "segments", "captions", "data"]),
  ).map((row) => {
    const start = asNumber(
      firstValue(row, ["startMs", "start_ms", "start", "offset"]),
    );
    const end = asNumber(firstValue(row, ["endMs", "end_ms"]));
    return {
      start_ms: start,
      duration_ms:
        asNumber(firstValue(row, ["duration_ms", "duration"])) ??
        (start != null && end != null ? Math.max(0, end - start) : undefined),
      text: firstString(row, ["text", "content", "utf8"]),
    };
  });
}

function redditPost(source: Record<string, unknown>) {
  const post = asRecord(firstValue(source, ["body.post", "post"]));
  if (!post) return undefined;
  const video = asRecord(firstValue(post, ["secure_media.reddit_video"]));
  return {
    reddit: {
      ...post,
      timestamp: post.created_utc,
      ext: {
        subreddit_id: post.subreddit_id,
        external_url: post.url_overridden_by_dest,
      },
      ...(video
        ? {
            media: [
              {
                type: "video",
                ...video,
                video_url: video.fallback_url,
                thumbnail_url: post.thumbnail,
              },
            ],
          }
        : {}),
    },
    comments: asArray(
      firstValue(source, ["body.post_comments", "post_comments"]),
    ),
  };
}

function rapidApiPayload(
  operation: RapidApiOperation,
  source: Record<string, unknown>,
) {
  switch (operation) {
    case "youtube-channel-search":
    case "youtube-channel-videos":
      return {
        youtube: source,
        items: asArray(firstValue(source, ["data", "items", "results"])),
        paging: {
          next_cursor: firstString(source, [
            "continuation",
            "next_cursor",
            "nextCursor",
          ]),
        },
      };
    case "youtube-channel":
      return {
        youtube: { ...source, handle: source.channelHandle ?? source.handle },
      };
    case "youtube-video":
      return firstString(source, ["title"]) ? { youtube: source } : undefined;
    case "youtube-audio":
      return { youtube: source };
    case "youtube-transcript":
      return {
        transcript: {
          language: firstString(source, [
            "selected.languageCode",
            "language",
            "lang",
          ]),
          segments: transcriptSegments(source),
        },
      };
    case "instagram-profile":
      return firstString(source, ["owner.username"])
        ? { instagram: source }
        : undefined;
    case "instagram-post":
      return asArray(source.media).length ? { instagram: source } : undefined;
    case "facebook-post": {
      const post =
        asRecord(source.results) ??
        asRecord(asArray(source.results)[0]) ??
        asRecord(source.post);
      return post && { facebook: post };
    }
    case "tiktok-post": {
      const post = asRecord(
        firstValue(source, ["itemInfo.itemStruct", "aweme_detail", "item"]),
      );
      return post && { tiktok: post };
    }
    case "reddit-post":
    case "reddit-comments":
      return redditPost(source);
    case "reddit-subreddit": {
      const body =
        asRecord(firstValue(source, ["body.data", "body"])) ?? source;
      if (!firstString(body, ["display_name", "name", "id"])) return undefined;
      return {
        reddit: {
          body: {
            ...body,
            ext: { active_users: body.active_user_count ?? body.online },
          },
        },
      };
    }
    case "rumble-video":
      return {
        item: {
          id: source.id,
          url: source.url,
          title: source.title,
          text: firstString(source, ["description_full", "description"]),
          author: {
            display_name: firstString(source, ["channel.name", "author.name"]),
            profile_url: firstString(source, ["channel.url", "author.url"]),
          },
          media: [{ role: "thumbnail", url: source.thumbnail }],
        },
        rumble: { duration_seconds: source.duration_s },
      };
  }
}

export function readRapidApiPayload(
  operation: RapidApiOperation,
  raw: unknown,
) {
  const root = asRecord(raw);
  if (root) {
    const status =
      asNumber(root.statusCode) ?? asNumber(root.code) ?? asNumber(root.status);
    if (
      (status != null && status !== 0 && status !== 200) ||
      root.success === false ||
      root.status === "error" ||
      root.error ||
      (root.data === null && root.msg)
    ) {
      throw new SocialContentProviderError({
        code: "provider_unavailable",
        message: `RapidAPI rejected ${operation}`,
      });
    }
    const source = asRecord(root.data) ?? asRecord(root.result) ?? root;
    const payload = rapidApiPayload(operation, source);
    if (payload) return payload;
  }
  throw new SocialContentProviderError({
    code: "invalid_response",
    message: `RapidAPI returned an invalid response for ${operation}`,
  });
}
