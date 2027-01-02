import { siteCopy } from "../../site-copies.ts";
/**
 * A stand-in for YouTube. The test browsers get it in place of the real site,
 * which asks for cookies, refuses to play to computers in data centers and
 * allows no copies of its pages. Every page here is our own.
 *
 * It has each element of `youtube-page-elements.ts` and changes videos with the
 * order and the delays of the real site. The live check
 * (`pnpm run test:live-youtube`) finds out when the real site changes.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { searchPage, shortPage, suggestionLabel, watchPage } from "./pages.ts";
import { findShortTitle, findVideo, suggestionsBeside } from "./videos.ts";

const DOMAINS = ["youtube.com", "ytimg.com"];
const TYPES: Record<string, string> = {
  "page.js": "text/javascript",
  "page.css": "text/css",
  "clip-19-seconds.webm": "video/webm",
  "clip-120-seconds.webm": "video/webm",
};

/** The live check and the memory benchmark need the real site. */
export const standInDomains = (env: NodeJS.ProcessEnv = process.env) =>
  env.E2E_LIVE_YOUTUBE === "1" ? [] : DOMAINS;

export const isStandInHost = (host = "") => {
  const hostname = host.toLowerCase().replace(/:\d+$/, "");
  return DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
};

function sendFile(
  name: string,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const body = readFileSync(join(import.meta.dirname, name));
  const headers = { "content-type": TYPES[name], "accept-ranges": "bytes" };
  // A video can only jump to another time when the server sends parts.
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
  if (!range) {
    response.writeHead(200, { ...headers, "content-length": body.length });
    response.end(body);
    return;
  }
  const start = Number(range[1]);
  const end = Math.min(Number(range[2] || Infinity), body.length - 1);
  if (start > end) {
    response.writeHead(416, { "content-range": `bytes */${body.length}` });
    response.end();
    return;
  }
  response.writeHead(206, {
    ...headers,
    "content-range": `bytes ${start}-${end}/${body.length}`,
    "content-length": end - start + 1,
  });
  response.end(body.subarray(start, end + 1));
}

function findPage(url: URL): string | undefined {
  const { pathname, searchParams } = url;
  if (pathname.startsWith("/channel/")) return siteCopy(url);
  if (pathname === "/watch") {
    const video = findVideo(searchParams.get("v"));
    return video && watchPage(video);
  }
  if (pathname === "/results")
    return searchPage(searchParams.get("search_query") ?? "");
  const shortId = /^\/shorts\/([\w-]+)$/.exec(pathname)?.[1];
  const title = shortId && findShortTitle(shortId);
  return title ? shortPage(shortId, title) : undefined;
}

export function answerStandIn(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const url = new URL(request.url ?? "/", "https://www.youtube.com");
  const file = /^\/stand-in\/([\w.-]+)$/.exec(url.pathname)?.[1];
  if (file && file in TYPES) {
    sendFile(file, request, response);
    return;
  }
  const id = url.searchParams.get("v");
  const video = findVideo(id);
  if (file === "video" && video) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        ...video,
        suggestions: suggestionsBeside(id).map((suggestion) => ({
          id: suggestion.id,
          title: suggestion.title,
          label: suggestionLabel(suggestion),
        })),
      }),
    );
    return;
  }
  const page = findPage(url);
  if (page) {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "require-trusted-types-for 'script'",
    });
    response.end(page);
    return;
  }
  if (request.headers["sec-fetch-dest"] === "document")
    console.error(
      `[youtube-stand-in] No page for ${url.href}. Add the video to testing/e2e/extension/youtube-stand-in/videos.ts`,
    );
  response.writeHead(404).end();
}
