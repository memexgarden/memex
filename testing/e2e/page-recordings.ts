import { socialDomains, socialPage } from "./social-pages.ts";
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
const redditPost = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../server/src/features/reddit/testing/reddit3-post-1n7e3n9-response.json",
    ),
    "utf8",
  ),
);
const directory = join(import.meta.dirname, "captures");
const pages = new Map<string, Recording["response"]>();
export const replayDomains = new Set([
  "wikipedia.org",
  "wikimedia.org",
  ...socialDomains,
]);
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
  if (isPictureHost(new URL(input).hostname))
    return {
      body: picture,
      status: 200,
      headers: {
        "content-type": "image/webp",
        "access-control-allow-origin": "*",
      },
    };
  const url = recordingUrl(input);
  if (url === "https://www.tiktok.com/stand-in/7603570874620382478.vtt") {
    return {
      status: 200,
      headers: { "content-type": "text/vtt" },
      body: readFileSync(
        join(
          import.meta.dirname,
          "../../server/src/features/tiktok/testing/post-detail-7603570874620382478.subtitle-eng-us.vtt",
        ),
      ),
    };
  }
  // The reader asks the server for the video of a page that we wrote.
  if (new URL(url).pathname === "/stand-in/clip-19-seconds.webm")
    return {
      status: 200,
      headers: { "content-type": "video/webm" },
      body: readFileSync(
        join(
          import.meta.dirname,
          "extension/youtube-stand-in/clip-19-seconds.webm",
        ),
      ),
    };
  // Derived from the Reddit3 capture. The browser reads Reddit's listing envelope.
  if (
    method === "GET" &&
    url ===
      "https://www.reddit.com/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression.json?sr_detail=1"
  ) {
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from(
        JSON.stringify([
          {
            data: {
              children: [{ kind: "t3", data: redditPost.body.body.post }],
            },
          },
          { data: { children: redditPost.body.body.post_comments } },
        ]),
      ),
    };
  }
  const html = socialPage(new URL(url));
  if (html && (method === "GET" || method === "HEAD"))
    return {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from(html),
    };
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

// Browser and backend both get a local picture for the hosts in the recordings.
const pictureHosts = new Set([
  "pbs.twimg.com",
  "unavatar.io",
  "yt3.googleusercontent.com",
  "scontent-arn2-1.cdninstagram.com",
  "instagram.fktw4-1.fna.fbcdn.net",
  "scontent.fsvq6-1.fna.fbcdn.net",
  "p19-sign.tiktokcdn-us.com",
  "p16-sign.tiktokcdn-us.com",
  "p16-pu-sign-useast8.tiktokcdn-us.com",
]);
for (const host of pictureHosts) replayDomains.add(host);
replayDomains.add("tiktokcdn.com");
const picture = readFileSync(
  join(
    import.meta.dirname,
    "../../client/src/files/images/hero-preview/paul-mit-avatar.webp",
  ),
);

export const isPictureHost = (host: string) =>
  pictureHosts.has(host.toLowerCase());

export const pictureFetch = () =>
  new Response(picture, {
    headers: {
      "content-type": "image/webp",
      "access-control-allow-origin": "*",
    },
  });

export function answerPicture(
  _request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
) {
  response
    .writeHead(200, {
      "content-type": "image/webp",
      "access-control-allow-origin": "*",
    })
    .end(picture);
}

export function answerPage(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
) {
  if (isPictureHost(request.headers.host ?? ""))
    return answerPicture(request, response);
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
