import { isHostOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import { tiktokUrl, youtubeUrl } from "./payload-helpers";
import { socialApiPaths } from "./requests";
import {
  ALL_OPERATIONS,
  getOperationConfig,
  type SocialContentProviderConfig,
} from "./provider-config";

type Operation = keyof typeof socialApiPaths;
export function standaloneRoutes(config: SocialContentProviderConfig) {
  const routes = new Map<string, Operation>();
  for (const operation of ALL_OPERATIONS) {
    // User tokens must stay on the user's own Memex server.
    if (
      operation === "x-authenticated-profile" ||
      operation === "web-json" ||
      operation === "reddit-comments"
    )
      continue;
    const provider = getOperationConfig(config, operation);
    if (!["socialcrawl", "rapidapi", "x", "public"].includes(provider.mode))
      continue;
    if (!provider.operations.includes(operation)) continue;
    if (
      operation === "reddit-post" &&
      provider.mode === "socialcrawl" &&
      !provider.operations.includes("reddit-comments")
    )
      continue;
    routes.set(socialApiPaths[operation], operation);
  }
  return routes;
}

export function standaloneInput(
  operation: Operation,
  query: URLSearchParams,
): Record<string, string> | undefined {
  const read = (name: string) => query.get(name)?.trim();
  const optional = (...fields: string[]) => {
    const input: Record<string, string> = {};
    for (const name of fields) {
      const value = read(name);
      if (value) input[name] = value;
    }
    return input;
  };
  const socialUrl = (field: string, ...domains: string[]) => {
    const url = read(field);
    if (!url || !URL.canParse(url)) return;
    const parsed = new URL(url);
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      domains.some((domain) => isHostOnDomain(parsed.hostname, domain))
    ) {
      return { url };
    }
  };

  switch (operation) {
    case "youtube-video":
    case "youtube-transcript":
    case "youtube-audio": {
      const id = read("id");
      if (!id) return;
      const language = read("lang");
      return {
        url: youtubeUrl(id),
        ...(operation === "youtube-transcript" && language ? { language } : {}),
      };
    }
    case "youtube-channel":
    case "youtube-channel-videos":
      if (!read("handle") && !read("channelId")) return;
      return operation === "youtube-channel"
        ? optional("handle", "channelId")
        : optional("handle", "channelId", "sort", "continuationToken");
    case "youtube-channel-search":
    case "substack-publication-search":
      if (!read("query")) return;
      return operation === "youtube-channel-search"
        ? optional("query")
        : optional("query", "page", "limit");
    case "x-profile": {
      const handle = read("handle");
      const userId = read("user_id");
      if (handle) return { handle };
      return userId ? { userId } : undefined;
    }
    case "x-post":
      return socialUrl("url", "twitter.com", "x.com");
    case "instagram-post":
      return socialUrl("url", "instagram.com");
    case "instagram-profile": {
      const handle = read("username");
      return handle ? { handle } : undefined;
    }
    case "facebook-post":
      return socialUrl("post_url", "facebook.com", "fb.watch");
    case "rumble-video":
    case "rumble-channel":
      return socialUrl("url", "rumble.com");
    case "linkedin-post":
    case "linkedin-company":
    case "linkedin-profile":
      return socialUrl("url", "linkedin.com");
    case "tiktok-post": {
      const id = read("videoId");
      return id ? { url: tiktokUrl(id) } : undefined;
    }
    case "reddit-post":
      return socialUrl("url", "reddit.com", "redd.it");
    case "reddit-subreddit":
      if (!read("subreddit")) return;
      return optional("subreddit");
  }
}
