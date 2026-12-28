import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

interface Recording {
  request: { url: string };
  response: {
    status: number;
    headers: Record<string, string>;
    gzipBodyFile: string;
  };
}

// The namespace bundles the preload away from the source directory.
const directory = join(import.meta.dirname, "captures");
const pages = new Map<string, Recording["response"]>();
export const replayDomains = new Set(["wikipedia.org", "wikimedia.org"]);
function register(folder: string, name: string) {
  const { request, response } = JSON.parse(
    readFileSync(join(directory, folder, name), "utf8"),
  ) as Recording;
  const url = new URL(request.url);
  if (!isReplayHost(url.hostname)) replayDomains.add(url.hostname);
  pages.set(url.href, {
    ...response,
    gzipBodyFile: join(directory, folder, response.gzipBodyFile),
  });
}
export function isReplayHost(host: string) {
  const hostname = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  return [...replayDomains].some(
    (domain) => hostname === domain || hostname.endsWith("." + domain),
  );
}
register("", "wikipedia-crumpet.json");
for (const name of readdirSync(join(directory, "pages")))
  if (name.endsWith(".json")) register("pages", name);

/**
 * The address that a recording is stored and found under. Only the recording
 * ignores campaign tags. The app still receives the submitted address and must
 * normalize it for storage.
 */
export function recordingUrl(input: string) {
  const url = new URL(input);
  url.hash = "";
  if (
    url.hostname.endsWith(".wikipedia.org") &&
    url.pathname.startsWith("/wiki/")
  ) {
    for (const key of new Set(url.searchParams.keys()))
      if (key.startsWith("utm_")) url.searchParams.delete(key);
  }
  return url.href;
}

/** The file name of a recording, without its suffix. */
export function recordingName(url: string) {
  const { hostname, pathname, search } = new URL(url);
  // An address with an escape or a slash cannot be a file name as it is.
  const article =
    hostname.endsWith(".wikipedia.org") && !search
      ? /^\/wiki\/([\w.()-]+)$/.exec(pathname)?.[1]
      : undefined;
  return `${hostname}-${article ?? createHash("sha256").update(url).digest("hex").slice(0, 20)}`;
}

export function recordedPage(input: string, method = "GET") {
  const url = recordingUrl(input);
  const page = pages.get(url);
  if (!page || (method !== "GET" && method !== "HEAD"))
    throw new Error(
      `Missing recording for ${method} ${url}. Run node testing/e2e/scripts/record-page.mjs '${url}'`,
    );
  const body = gunzipSync(readFileSync(page.gzipBodyFile));
  const headers = { ...page.headers };
  delete headers["set-cookie"];
  return { status: page.status, headers, body };
}

// Favicon discovery also probes the site root for icon links.
function optionalAsset(
  url: string,
  { agent, destination }: { agent?: string; destination?: string | null },
) {
  const { pathname, hostname } = new URL(url);
  const isWikipedia = hostname.endsWith(".wikipedia.org");
  // Names of articles can end as those of files, such as `/wiki/Node.js`.
  const isPage =
    ["document", "iframe"].includes(destination ?? "") ||
    (isWikipedia && pathname.startsWith("/wiki/"));
  return (
    // The feed addresses that `public-web-detection.ts` probes.
    /^\/(?:feed\/?|rss|(?:rss|index|atom)\.xml|blog\/feed\/)$/.test(pathname) ||
    (isWikipedia && ["/w/load.php", "/manifest.json"].includes(pathname)) ||
    agent?.includes("FaviconFetcher/") ||
    // The viewer proxy asks for the parts of a page without `sec-fetch-dest`.
    (!isPage &&
      /\.(?:ico|png|svg|jpe?g|gif|webp|avif|m?js|woff2?)$/i.test(pathname))
  );
}

export function recordedFetch(request: Request): Response {
  if (
    !pages.has(request.url.split("#")[0]!) &&
    optionalAsset(request.url, {
      agent: request.headers.get("user-agent") ?? "",
      destination: request.headers.get("sec-fetch-dest"),
    })
  )
    return new Response(null, { status: 404 });
  const { body, status, headers } = recordedPage(request.url, request.method);
  return new Response(request.method === "HEAD" ? null : new Uint8Array(body), {
    status,
    headers,
  });
}

export function answerPage(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
) {
  const url = "https://" + request.headers.host + request.url;
  try {
    const { body, status, headers } = recordedPage(url, request.method);
    response.writeHead(status, headers).end(body);
  } catch (error) {
    const destination = request.headers["sec-fetch-dest"]?.toString();
    if (
      optionalAsset(url, {
        agent: request.headers["user-agent"],
        destination,
      }) ||
      (destination && destination !== "document" && destination !== "iframe")
    ) {
      response.writeHead(404).end();
      return;
    }
    console.error("[fake-openrouter]", String(error));
    response
      .writeHead(400, { "content-type": "text/plain" })
      .end(String(error));
  }
}
