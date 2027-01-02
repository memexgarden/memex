import { Effect } from "effect";
import { runForClient } from "../../core/handlers/handler-effect";
import type { ViewerProxyEnv, WorkerContext } from "../types";
import { attempt, attemptSync } from "../utils/attempt";
import {
  getCacheApi,
  getRetryAfterDelayMs,
  VIEWER_PROXY_CACHE_TTL_SECONDS,
  withCacheStatus,
  withViewerProxyCacheHeaders,
} from "../utils/viewer-proxy-cache";
import { getOriginQueue } from "../utils/origin-request-queue";
import {
  rewriteStyleUrls,
  transformHtmlResponse,
  VIEWER_PROXY_PATH,
} from "../utils/viewer-proxy-rewrite";
import {
  getAllowedParentOrigins,
  normalizeOrigin,
  resolveAndValidateViewerProxyUrl,
} from "../utils/viewer-proxy-urls";

const VIEWER_PROXY_REQUEST_TIMEOUT_MS = 20_000;
const VIEWER_PROXY_MAX_REDIRECTS = 5;
const VIEWER_PROXY_MAX_HTML_BYTES = 10 * 1024 * 1024;
const VIEWER_PROXY_MAX_CSS_BYTES = 10 * 1024 * 1024;
const VIEWER_PROXY_MAX_ASSET_BYTES = 75 * 1024 * 1024;
const VIEWER_PROXY_DEFAULT_USER_AGENT =
  "MemexViewerProxy/1.0 (+https://memex.garden)";

const REQUEST_HEADER_ALLOWLIST = ["accept", "accept-language", "range"];

// Proxied responses share the app's URL origin. The sandbox gives them an opaque
// origin in every context, including a top-level navigation to the proxy URL.
// allow-same-origin must never be added here.
const VIEWER_PROXY_SANDBOX_CSP = "sandbox allow-scripts allow-popups";
const WORKER_FETCH_DESTINATIONS = new Set([
  "serviceworker",
  "sharedworker",
  "worker",
]);

const RESPONSE_HEADER_BLOCKLIST = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "cross-origin-embedder-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "clear-site-data",
  "nel",
  "permissions-policy",
  "report-to",
  "reporting-endpoints",
  "service-worker-allowed",
  "set-cookie",
  "set-cookie2",
  "strict-transport-security",
  "x-frame-options",
]);

type ViewerProxyResponseKind = "html" | "css" | "asset";

type CloudflareFetchInit = RequestInit & {
  cf?: {
    scrapeShield?: boolean;
    cacheEverything?: boolean;
    cacheTtlByStatus?: Record<string, number>;
  };
};

const originRetryAfterUntilMs = new Map<string, number>();

class ViewerProxyFetchError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ViewerProxyFetchError";
  }
}

const json = (
  body: unknown,
  status = 200,
  headers = new Headers(),
): Response => {
  const nextHeaders = new Headers(headers);
  nextHeaders.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: nextHeaders,
  });
};

const getViewerProxyUserAgent = (env: ViewerProxyEnv): string =>
  env.VIEWER_PROXY_USER_AGENT?.trim() || VIEWER_PROXY_DEFAULT_USER_AGENT;

const addCorsHeaders = (
  headers: Headers,
  request: Request,
  env: ViewerProxyEnv,
): Headers => {
  const origin = request.headers.get("origin");
  // 'null' is the sandboxed proxied page loading its own subresources.
  if (
    !origin ||
    (origin !== "null" &&
      !getAllowedParentOrigins(env).has(normalizeOrigin(origin)))
  ) {
    return headers;
  }

  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "false");
  headers.append("vary", "Origin");
  return headers;
};

const handleOptions = (request: Request, env: ViewerProxyEnv): Response => {
  const requestedMethod =
    request.headers.get("access-control-request-method") ?? "GET";
  const requestedHeaders =
    request.headers.get("access-control-request-headers") ?? "";
  const headers = addCorsHeaders(new Headers(), request, env);
  headers.set("access-control-allow-methods", "GET, HEAD, OPTIONS");
  headers.set("access-control-allow-headers", requestedHeaders);
  headers.set("access-control-max-age", "86400");
  headers.set("allow", "GET, HEAD, OPTIONS");

  if (!["GET", "HEAD"].includes(requestedMethod.toUpperCase())) {
    return new Response(null, { status: 405, headers });
  }

  return new Response(null, { status: 204, headers });
};

const isWorkerScriptRequest = (request: Request): boolean =>
  request.headers.has("service-worker") ||
  WORKER_FETCH_DESTINATIONS.has(
    request.headers.get("sec-fetch-dest")?.toLowerCase() ?? "",
  );

const isServiceWorkerScriptRequest = (request: Request): boolean =>
  request.headers.has("service-worker") ||
  request.headers.get("sec-fetch-dest")?.toLowerCase() === "serviceworker";

const buildForwardedHeaders = (
  request: Request,
  targetUrl: URL,
  env: ViewerProxyEnv,
): Headers => {
  const headers = new Headers();

  for (const headerName of REQUEST_HEADER_ALLOWLIST) {
    const value = request.headers.get(headerName);
    if (value) {
      headers.set(headerName, value);
    }
  }

  if (!headers.has("accept")) {
    headers.set(
      "accept",
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    );
  }
  if (!headers.has("accept-language")) {
    headers.set("accept-language", "en-US,en;q=0.9");
  }
  headers.set("referer", `${targetUrl.origin}/`);
  headers.set("user-agent", getViewerProxyUserAgent(env));
  headers.set("api-user-agent", getViewerProxyUserAgent(env));

  return headers;
};

const isCacheableViewerProxyRequest = (request: Request): boolean =>
  request.method === "GET" && !request.headers.has("range");

const buildUpstreamCacheKey = (params: {
  request: Request;
  targetUrl: URL;
  env: ViewerProxyEnv;
}): Request => {
  const forwardedHeaders = buildForwardedHeaders(
    params.request,
    params.targetUrl,
    params.env,
  );
  const cacheUrl = new URL("/__viewer-proxy-cache", params.request.url);
  cacheUrl.searchParams.set("url", params.targetUrl.toString());
  cacheUrl.searchParams.set("accept", forwardedHeaders.get("accept") ?? "");
  cacheUrl.searchParams.set(
    "accept-language",
    forwardedHeaders.get("accept-language") ?? "",
  );

  return new Request(cacheUrl.toString(), { method: "GET" });
};

type UpstreamParams = {
  request: Request;
  targetUrl: URL;
  env: ViewerProxyEnv;
  context?: WorkerContext;
};

const fetchTarget = ({ request, targetUrl, env }: UpstreamParams) =>
  attempt((signal) => {
    const fetchInit: CloudflareFetchInit = {
      method: request.method,
      headers: buildForwardedHeaders(request, targetUrl, env),
      redirect: "manual",
      signal,
      cf: {
        scrapeShield: false,
        cacheEverything: true,
        cacheTtlByStatus: {
          "200-299": VIEWER_PROXY_CACHE_TTL_SECONDS,
          "300-399": 30,
          "404": 60,
          "429": 0,
          "500-599": 0,
        },
      },
    };
    return fetch(targetUrl.toString(), fetchInit);
  });

const getCacheableUpstreamResponse = Effect.fnUntraced(function* (
  params: UpstreamParams,
) {
  const { request, targetUrl, env, context } = params;
  const { origin } = targetUrl;
  const shouldUseCache = isCacheableViewerProxyRequest(request);
  const cache = shouldUseCache ? getCacheApi() : null;
  const cacheKey = shouldUseCache
    ? yield* attemptSync(() =>
        buildUpstreamCacheKey({ request, targetUrl, env }),
      )
    : null;

  if (cache && cacheKey) {
    const cached = yield* attempt(() => cache.match(cacheKey));
    if (cached) {
      return yield* attemptSync(() => withCacheStatus(cached, "hit"));
    }
  }

  const fetchWithCooldown = Effect.gen(function* () {
    const retryAfterUntil = originRetryAfterUntilMs.get(origin) ?? 0;
    if (retryAfterUntil > Date.now()) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((retryAfterUntil - Date.now()) / 1000),
      );
      return yield* Effect.fail(
        new ViewerProxyFetchError(
          429,
          `Viewer proxy upstream rate-limited; retry after ${retryAfterSeconds} seconds`,
        ),
      );
    }

    const response = yield* fetchTarget(params);
    if (response.status === 429) {
      const retryAfterDelayMs = getRetryAfterDelayMs(response);
      if (retryAfterDelayMs != null) {
        originRetryAfterUntilMs.set(origin, Date.now() + retryAfterDelayMs);
      }
      if (cache && cacheKey) {
        const cached = yield* attempt(() => cache.match(cacheKey));
        if (cached) {
          return yield* attemptSync(() =>
            withCacheStatus(cached, "hit-after-429"),
          );
        }
      }
    }

    if (cache && cacheKey && response.status >= 200 && response.status < 300) {
      return yield* attempt(async () => {
        const cacheable = withViewerProxyCacheHeaders(response.clone());
        await cache.put(cacheKey, cacheable.clone());
        return cacheable;
      });
    }

    return response;
  });

  const { promise: finished, resolve: finish } = Promise.withResolvers<void>();
  // The Worker must stay alive after its client leaves, because the fetch must
  // give its place in the queue back.
  context?.waitUntil(finished);

  // Each client has its own fetch. A Worker request cannot read a response
  // that another request started.
  return yield* getOriginQueue(origin)
    .run(fetchWithCooldown)
    .pipe(
      Effect.timeoutOrElse({
        duration: VIEWER_PROXY_REQUEST_TIMEOUT_MS,
        orElse: () =>
          Effect.fail(
            new ViewerProxyFetchError(
              504,
              "Timed out fetching viewer proxy URL",
            ),
          ),
      }),
      Effect.ensuring(Effect.sync(finish)),
    );
});

const fetchUpstream = Effect.fnUntraced(function* (params: {
  request: Request;
  env: ViewerProxyEnv;
  context?: WorkerContext;
  initialUrl: URL;
}) {
  const { request, env, context } = params;
  let currentUrl = params.initialUrl;

  for (
    let redirectCount = 0;
    redirectCount <= VIEWER_PROXY_MAX_REDIRECTS;
    redirectCount += 1
  ) {
    const response = yield* getCacheableUpstreamResponse({
      request,
      targetUrl: currentUrl,
      env,
      context,
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ViewerProxyFetchError
          ? error
          : new ViewerProxyFetchError(502, "Failed to fetch viewer proxy URL"),
      ),
    );

    if (response.status < 300 || response.status >= 400) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get("location");
    if (!location) {
      return { response, finalUrl: currentUrl };
    }

    const baseUrl = currentUrl.toString();
    currentUrl = yield* attemptSync(() =>
      resolveAndValidateViewerProxyUrl(location, env, baseUrl),
    );
    if (
      isDocumentNavigationRequest(request) &&
      !isSameSiteViewerUrl(currentUrl, params.initialUrl)
    ) {
      return yield* Effect.fail(
        new ViewerProxyFetchError(
          502,
          "Viewer proxy blocked a cross-site redirect",
        ),
      );
    }
  }

  return yield* Effect.fail(
    new ViewerProxyFetchError(508, "Too many viewer proxy redirects"),
  );
});

/**
 * A document load (the viewer's page or a frame inside it) runs with the
 * page's authority, so it may only follow redirects within the same site.
 * Browsers omit Sec-Fetch-Mode on insecure origins; treat that as a document.
 */
const isDocumentNavigationRequest = (request: Request): boolean => {
  const mode = request.headers.get("sec-fetch-mode");
  return mode == null || mode === "navigate";
};

// The viewer proxy requires equal hostnames after normalization.
const normalizeSiteHostname = (hostname: string): string =>
  hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");

const isSameSiteViewerUrl = (url: URL, siteUrl: URL): boolean =>
  normalizeSiteHostname(url.hostname) ===
  normalizeSiteHostname(siteUrl.hostname);

const isHtmlResponse = (response: Response): boolean => {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return (
    contentType.includes("text/html") ||
    contentType.includes("application/xhtml+xml")
  );
};

const isCssResponse = (response: Response): boolean => {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.includes("text/css");
};

const getContentLength = (response: Response): number | null => {
  const value = response.headers.get("content-length");
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const getResponseSizeLimit = (kind: ViewerProxyResponseKind): number => {
  if (kind === "html") {
    return VIEWER_PROXY_MAX_HTML_BYTES;
  }
  if (kind === "css") {
    return VIEWER_PROXY_MAX_CSS_BYTES;
  }
  return VIEWER_PROXY_MAX_ASSET_BYTES;
};

const getResponseKind = (response: Response): ViewerProxyResponseKind => {
  if (isHtmlResponse(response)) {
    return "html";
  }
  if (isCssResponse(response)) {
    return "css";
  }
  return "asset";
};

const assertResponseSizeAllowed = (
  response: Response,
  kind: ViewerProxyResponseKind,
): void => {
  const contentLength = getContentLength(response);
  if (contentLength == null) {
    return;
  }
  const maxBytes = getResponseSizeLimit(kind);
  if (contentLength > maxBytes) {
    throw new ViewerProxyFetchError(
      413,
      `Viewer proxy response is too large (${contentLength} bytes)`,
    );
  }
};

const copyResponseHeaders = (
  response: Response,
  transformBody: boolean,
): Headers => {
  const headers = new Headers();

  for (const [name, value] of response.headers) {
    const normalizedName = name.toLowerCase();
    if (RESPONSE_HEADER_BLOCKLIST.has(normalizedName)) {
      continue;
    }
    if (
      transformBody &&
      (normalizedName === "content-length" ||
        normalizedName === "content-encoding" ||
        normalizedName === "content-range")
    ) {
      continue;
    }
    headers.set(name, value);
  }

  headers.set("content-security-policy", VIEWER_PROXY_SANDBOX_CSP);
  headers.set("x-content-type-options", "nosniff");
  return headers;
};

const transformCssResponse = async (params: {
  response: Response;
  requestUrl: URL;
  finalUrl: URL;
  env: ViewerProxyEnv;
  headers: Headers;
}): Promise<Response> => {
  const css = await params.response.text();
  const maxBytes = getResponseSizeLimit("css");
  if (new TextEncoder().encode(css).byteLength > maxBytes) {
    throw new ViewerProxyFetchError(
      413,
      `Viewer proxy response is too large for CSS transform`,
    );
  }

  return new Response(
    rewriteStyleUrls({
      value: css,
      requestUrl: params.requestUrl,
      baseUrl: params.finalUrl.toString(),
      env: params.env,
    }),
    {
      status: params.response.status,
      statusText: params.response.statusText,
      headers: params.headers,
    },
  );
};

export async function handleViewerProxyRequest(
  request: Request,
  env: ViewerProxyEnv,
  context?: WorkerContext,
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const corsHeaders = addCorsHeaders(new Headers(), request, env);

  if (request.method === "OPTIONS") {
    return handleOptions(request, env);
  }

  if (requestUrl.pathname === "/__health") {
    return json(
      {
        ok: true,
        host: requestUrl.hostname,
        mode: "viewer-proxy",
      },
      200,
      corsHeaders,
    );
  }

  if (requestUrl.pathname !== VIEWER_PROXY_PATH) {
    return json({ error: "Not found" }, 404, corsHeaders);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    const headers = new Headers(corsHeaders);
    headers.set("allow", "GET, HEAD, OPTIONS");
    return json({ error: "Method not allowed" }, 405, headers);
  }

  if (isWorkerScriptRequest(request)) {
    const headers = new Headers(corsHeaders);
    // A worker that an old proxied page registered asks for its own script
    // here on each update check, and that request bypasses the worker.
    // Off by default because clearing storage signs the user out.
    if (
      env.VIEWER_PROXY_CLEAR_SITE_DATA === "true" &&
      isServiceWorkerScriptRequest(request)
    ) {
      headers.set("clear-site-data", '"storage"');
    }
    return json(
      { error: "Viewer proxy does not serve worker scripts" },
      403,
      headers,
    );
  }

  let sourceUrl: URL;
  try {
    sourceUrl = resolveAndValidateViewerProxyUrl(
      requestUrl.searchParams.get("url") ?? "",
      env,
    );
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error ? error.message : "Invalid viewer proxy URL",
      },
      400,
      corsHeaders,
    );
  }

  let response: Response;
  let finalUrl: URL;
  try {
    const result = await runForClient(
      fetchUpstream({ request, env, context, initialUrl: sourceUrl }),
      {
        signal: request.signal,
        createClientLeftError: () =>
          new ViewerProxyFetchError(499, "Viewer proxy client left"),
      },
    );
    response = result.response;
    finalUrl = result.finalUrl;
    assertResponseSizeAllowed(response, getResponseKind(response));
  } catch (error) {
    if (error instanceof ViewerProxyFetchError) {
      return json({ error: error.message }, error.status, corsHeaders);
    }
    return json({ error: "Viewer proxy request failed" }, 502, corsHeaders);
  }

  const responseKind = getResponseKind(response);
  const transformHtml = request.method === "GET" && responseKind === "html";
  const transformCss = request.method === "GET" && responseKind === "css";
  const transformBody = transformHtml || transformCss;
  const headers = addCorsHeaders(
    copyResponseHeaders(response, transformBody),
    request,
    env,
  );
  headers.set("x-memex-viewer-proxy-source-url", finalUrl.toString());

  if (!transformBody) {
    return new Response(request.method === "HEAD" ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  if (transformCss) {
    try {
      return await transformCssResponse({
        response,
        requestUrl,
        finalUrl,
        env,
        headers,
      });
    } catch (error) {
      if (error instanceof ViewerProxyFetchError) {
        return json({ error: error.message }, error.status, corsHeaders);
      }
      return json(
        { error: "Viewer proxy CSS transform failed" },
        502,
        corsHeaders,
      );
    }
  }

  const transformedResponse = transformHtmlResponse({
    response: new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
    requestUrl,
    finalUrl,
    env,
  });

  return transformedResponse;
}
