import {
  isHostOnDomain,
  parseUrlWithDefaultHttps,
} from "@app/common/features/core/utils/url-utils/url-host";

const TWITTER_DOMAINS = ["x.com", "twitter.com"];

const RESERVED_TWITTER_SEGMENTS = new Set([
  "i",
  "notifications",
  "explore",
  "messages",
  "search",
  "search-advanced",
  "search-home",
  "home",
  "settings",
  "tos",
  "privacy",
]);

function parseTwitterUrl(url: string): URL | null {
  const parsed = parseUrlWithDefaultHttps(url);
  return parsed &&
    TWITTER_DOMAINS.some((domain) => isHostOnDomain(parsed.hostname, domain))
    ? parsed
    : null;
}

export function getTweetIdFromUrl(url: string): string | null {
  const parsed = parseTwitterUrl(url);
  return parsed?.pathname.match(/\/status\/([^/]+)/)?.[1] ?? null;
}

export function getTwitterHandleFromUrl(url: string): string | null {
  const parsed = parseTwitterUrl(url);
  return parsed?.pathname.split("/")[1] || null;
}

export function getTwitterProfileIdFromUrl(url: string): string | null {
  const parsed = parseTwitterUrl(url);
  if (!parsed) {
    return null;
  }

  const { pathname } = parsed;
  // Every segment counts, because legal pages put a locale first (/en/privacy).
  const hasReservedSegment = pathname
    .split("/")
    .some((segment) => RESERVED_TWITTER_SEGMENTS.has(segment));

  if (hasReservedSegment || pathname.includes("/status/")) {
    return null;
  }

  return getTwitterHandleFromUrl(url);
}
