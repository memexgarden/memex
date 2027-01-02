import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";

/** Stands for the address of every self-hosted server, which can name a person. */
const SELF_HOSTED = "self-hosted";
const HIDDEN = ":hidden";
const PUBLIC_SECTIONS = new Set(["blog", "compare", "skills", "tools"]);
const PAGES = new Set([
  "admin",
  "ai-chat",
  "ask",
  "auth",
  "checkout",
  "components",
  "dashboard",
  "extension-pairing",
  "get-started",
  "integrations",
  "invite",
  "iospreview",
  "landing-sidebar-demo",
  "landing-youtube-demo",
  "login",
  "migrate",
  "note",
  "onboarding",
  "privacy",
  "read",
  "search",
  "settings",
  "summarize",
  "terms",
  "transcribe",
  "upgradeSuccessful",
  "views",
]);
const CAMPAIGN_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
];

/**
 * Keeps the page names that Memex defines and replaces every other part. An
 * address can hold a saved address (`/read/https://…`), a search or an ID.
 */
export function toSafePath(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  if (PUBLIC_SECTIONS.has(parts[0]) && parts.length <= 2) {
    const isPublicSlug = parts.every((part) => /^[a-z0-9-]{1,80}$/.test(part));
    if (isPublicSlug) return `/${parts.join("/")}`;
  }
  const safe: string[] = [];
  for (const part of parts) {
    if (!PAGES.has(part)) {
      safe.push(HIDDEN);
      break;
    }
    safe.push(part);
  }
  return `/${safe.join("/")}`;
}

export function toSafeHost(host: unknown): string {
  return host === new URL(HOSTED_MEMEX_PUBLIC_ORIGIN).host
    ? String(host)
    : SELF_HOSTED;
}

/** Whether the address holds an address or an ID of something saved. */
export function isSavedAddress(url: string): boolean {
  return (
    !URL.canParse(url) || toSafePath(new URL(url).pathname).endsWith(HIDDEN)
  );
}

/**
 * The campaign that brought a visitor. An address inside this one, such as
 * `/read/https://…?utm_campaign=…`, has a campaign of its own, which is part
 * of what a person saved.
 */
export function getSafeCampaign(url: unknown): Record<string, string> {
  if (typeof url !== "string" || !URL.canParse(url)) return {};
  const { searchParams } = new URL(url);
  const holdsAddress = [...searchParams.values()].some((value) =>
    /:\/\/|^www\./i.test(value),
  );
  if (holdsAddress || isSavedAddress(url)) return {};
  return Object.fromEntries(
    CAMPAIGN_PARAMS.flatMap((name) => {
      const value = toSafeWord(searchParams.get(name));
      return value ? [[name, value]] : [];
    }),
  );
}

/** The page of this site with only the campaign values of its query. */
export function toSafePageUrl(url: string): string {
  if (!URL.canParse(url)) return "";
  const { host, pathname } = new URL(url);
  const query = new URLSearchParams(getSafeCampaign(url)).toString();
  return `https://${toSafeHost(host)}${toSafePath(pathname)}${query ? `?${query}` : ""}`;
}

/**
 * Only the site that a visitor came from, never the page on it. PostHog calls
 * a visit without one "$direct".
 */
export function getSafeReferrer(referrer: string): Record<string, string> {
  const site = URL.canParse(referrer) ? new URL(referrer) : null;
  return {
    $referrer: site?.origin ?? "$direct",
    $referring_domain: site?.host ?? "$direct",
  };
}

/** A short developer-made word, such as an error context. Anything else is empty. */
export function toSafeWord(value: unknown): string {
  if (typeof value !== "string") return "";
  const isIdOrAddress = /\d{5,}|[\da-f]{8}-[\da-f]{4}|\/\/|@/i.test(value);
  return !isIdOrAddress && /^[\w:./\- ]{1,80}$/.test(value) ? value : "";
}
