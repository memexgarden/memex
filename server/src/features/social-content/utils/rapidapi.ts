import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";

const instagram = "instagram-downloader-v2-scraper-reels-igtv-posts-stories";
const routes = {
  "youtube-video": ["yt-api", "/video/info"],
  "youtube-audio": ["yt-api", "/dl"],
  "youtube-transcript": ["yt-api", "/get_transcript"],
  "youtube-channel": ["yt-api", "/channel/about"],
  "youtube-channel-search": ["yt-api", "/search"],
  "youtube-channel-videos": ["yt-api", "/channel/videos"],
  "instagram-post": [instagram, "/get-post"],
  "instagram-profile": [instagram, "/get-post"],
  "reddit-post": ["reddit3", "/v1/reddit/post"],
  "reddit-comments": ["reddit3", "/v1/reddit/post"],
  "reddit-subreddit": ["reddit3", "/v1/reddit/subreddit/info"],
  "tiktok-post": ["tiktok-api23", "/api/post/detail"],
  "facebook-post": ["facebook-scraper3", "/post"],
  "rumble-video": ["rumble-api-by-api-sh", "/rumble/v1/video"],
} satisfies Partial<Record<MemexSocialOperation, [string, string]>>;

export type RapidApiOperation = keyof typeof routes;
export const rapidApiOperations: MemexSocialOperation[] = Object.keys(
  routes,
) as RapidApiOperation[];

export function isRapidApiOperation(
  operation: MemexSocialOperation,
): operation is RapidApiOperation {
  return Object.hasOwn(routes, operation);
}

export function rapidApiUrl(
  operation: RapidApiOperation,
  query: Record<string, string | undefined>,
): URL {
  const [service, path] = routes[operation];
  const url = new URL(path, `https://${service}.p.rapidapi.com`);
  for (const [key, value] of Object.entries(query)) {
    if (value) url.searchParams.set(key, value);
  }
  return url;
}
