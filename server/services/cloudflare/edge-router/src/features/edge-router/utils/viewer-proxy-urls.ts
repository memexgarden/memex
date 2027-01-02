import type { ViewerProxyEnv } from "../types";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "0.0.0.0",
  "127.0.0.1",
  "::1",
  "[::1]",
  "10.0.2.2",
  "host.docker.internal",
  "metadata.google.internal",
  "kubernetes.default.svc",
  "kubernetes.default.svc.cluster.local",
]);

const parseCsv = (value?: string): string[] =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

export const normalizeOrigin = (origin: string): string =>
  origin.replace(/\/$/, "");

export const getAppOrigin = (env: ViewerProxyEnv): string =>
  normalizeOrigin(
    (env.PUBLIC_HOST === "*" && env.APP_ORIGIN?.trim()) ||
      env.MEMEX_PUBLIC_ORIGIN?.trim() ||
      env.PUBLIC_ORIGIN?.trim() ||
      env.APP_ORIGIN?.trim() ||
      "https://memex.garden",
  );

export const getAllowedParentOrigins = (env: ViewerProxyEnv): Set<string> => {
  const origins = new Set([
    "https://memex.garden",
    "https://www.memex.garden",
    "http://localhost:3002",
    "http://127.0.0.1:3002",
  ]);

  origins.add(getAppOrigin(env));
  const publicOrigin = env.MEMEX_PUBLIC_ORIGIN || env.PUBLIC_ORIGIN;
  if (publicOrigin) origins.add(normalizeOrigin(publicOrigin));
  for (const origin of parseCsv(env.ALLOWED_PARENT_ORIGINS)) {
    origins.add(normalizeOrigin(origin));
  }

  return origins;
};

const isLikelyIpv4Address = (hostname: string): boolean =>
  /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);

const isLikelyIpv6Address = (hostname: string): boolean =>
  hostname.replace(/^\[|\]$/g, "").includes(":");

const isPrivateIpv4Address = (hostname: string): boolean => {
  const parts = hostname.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
};

const isPrivateIpv6Address = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "::1" ||
    normalized.startsWith("fe80:") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  );
};

const getBlockedRuntimeHostnames = (env: ViewerProxyEnv): Set<string> => {
  const hostnames = new Set(BLOCKED_HOSTNAMES);
  for (const value of [
    env.PUBLIC_HOST,
    env.AUTH_ORIGIN,
    env.STORAGE_ORIGIN,
    env.REST_ORIGIN,
    env.REALTIME_ORIGIN,
    env.ALWAYS_ON_FUNCTIONS_ORIGIN,
    env.SERVERLESS_FUNCTIONS_ORIGIN,
  ]) {
    if (!value?.trim()) {
      continue;
    }
    try {
      hostnames.add(new URL(value).hostname.toLowerCase());
    } catch {
      hostnames.add(value.toLowerCase());
    }
  }
  return hostnames;
};

const isBlockedViewerProxyUrl = (url: URL, env: ViewerProxyEnv): boolean => {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return true;
  }

  const hostname = url.hostname.toLowerCase().trim();
  if (!hostname || getBlockedRuntimeHostnames(env).has(hostname)) {
    return true;
  }
  if (hostname.endsWith(".local")) {
    return true;
  }
  if (isLikelyIpv4Address(hostname) && isPrivateIpv4Address(hostname)) {
    return true;
  }
  if (isLikelyIpv6Address(hostname) && isPrivateIpv6Address(hostname)) {
    return true;
  }

  return false;
};

export function resolveAndValidateViewerProxyUrl(
  rawUrl: string,
  env: ViewerProxyEnv,
  baseUrl?: string,
): URL {
  const normalized = rawUrl.trim();
  if (!normalized) {
    throw new Error('Missing "url" query parameter');
  }

  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(normalized, baseUrl) : new URL(normalized);
  } catch {
    throw new Error("Invalid viewer proxy URL");
  }

  if (isBlockedViewerProxyUrl(parsed, env)) {
    throw new Error("Blocked viewer proxy URL");
  }

  return parsed;
}
