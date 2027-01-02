import type { ViewerProxyEnv } from "../types";
import {
  getAllowedParentOrigins,
  getAppOrigin,
  normalizeOrigin,
  resolveAndValidateViewerProxyUrl,
} from "./viewer-proxy-urls";

interface HTMLRewriterElement {
  tagName: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(content: string, options?: { html?: boolean }): void;
  prepend(content: string, options?: { html?: boolean }): void;
  remove(): void;
}

interface HTMLRewriterText {
  text: string;
  lastInTextNode: boolean;
  replace(content: string, options?: { html?: boolean }): void;
}

declare class HTMLRewriter {
  on(
    selector: string,
    handlers: {
      element?(element: HTMLRewriterElement): void;
      text?(text: HTMLRewriterText): void;
    },
  ): HTMLRewriter;
  transform(response: Response): Response;
}

export const VIEWER_PROXY_PATH = "/api/proxy";
const VIEWER_CONTENT_BRIDGE_CONFIG_GLOBAL = "__memexViewerContentBridgeConfig";
const VIEWER_CONTENT_RUNTIME_PATH = "/viewer-content-runtime.js";
const VIEWER_SOURCE_URL_META_NAME = "memex-source-url";

const URL_ATTRIBUTES_BY_TAG: Record<string, string[]> = {
  a: ["href"],
  area: ["href"],
  audio: ["src"],
  embed: ["src"],
  form: ["action"],
  iframe: ["src"],
  img: ["src", "longdesc"],
  input: ["src", "formaction"],
  link: ["href"],
  object: ["data"],
  script: ["src"],
  source: ["src"],
  track: ["src"],
  video: ["src", "poster"],
};

const SRCSET_ATTRIBUTES_BY_TAG: Record<string, string[]> = {
  img: ["srcset"],
  source: ["srcset"],
};

const STYLE_URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const STYLE_IMPORT_PATTERN =
  /@import\s+(?:url\(\s*)?(?:(['"])([^'")]+)\1|([^'"\s)]+))\s*\)?/gi;

const isRewritableUrl = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length > 0 &&
    !normalized.startsWith("#") &&
    !normalized.startsWith("about:") &&
    !normalized.startsWith("blob:") &&
    !normalized.startsWith("data:") &&
    !normalized.startsWith("javascript:") &&
    !normalized.startsWith("mailto:") &&
    !normalized.startsWith("tel:")
  );
};

const decodeHtmlAttributeEntities = (value: string): string =>
  value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_match, codePoint: string) => {
      const parsed = Number.parseInt(codePoint, 10);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 0x10ffff
        ? String.fromCodePoint(parsed)
        : _match;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, codePoint: string) => {
      const parsed = Number.parseInt(codePoint, 16);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 0x10ffff
        ? String.fromCodePoint(parsed)
        : _match;
    });

const buildProxyUrl = (params: {
  requestUrl: URL;
  targetUrl: string;
  baseUrl: string;
  env: ViewerProxyEnv;
  decodeHtmlEntities?: boolean;
}): string => {
  const targetUrl = params.decodeHtmlEntities
    ? decodeHtmlAttributeEntities(params.targetUrl)
    : params.targetUrl;

  if (!isRewritableUrl(targetUrl)) {
    return params.targetUrl;
  }

  let resolvedTarget: URL;
  try {
    resolvedTarget = resolveAndValidateViewerProxyUrl(
      targetUrl,
      params.env,
      params.baseUrl,
    );
  } catch {
    return params.targetUrl;
  }

  const proxyUrl = new URL(VIEWER_PROXY_PATH, params.requestUrl.origin);
  proxyUrl.searchParams.set("url", resolvedTarget.toString());

  const frameId =
    params.requestUrl.searchParams.get("frameId") ??
    params.requestUrl.searchParams.get("bridgeId");
  const parentOrigin = params.requestUrl.searchParams.get("parentOrigin");
  if (frameId) {
    proxyUrl.searchParams.set("frameId", frameId);
  }
  if (parentOrigin) {
    proxyUrl.searchParams.set("parentOrigin", parentOrigin);
  }

  return proxyUrl.toString();
};

export const rewriteStyleUrls = (params: {
  value: string;
  requestUrl: URL;
  baseUrl: string;
  env: ViewerProxyEnv;
}): string =>
  params.value
    .replace(STYLE_URL_PATTERN, (match, quote: string, rawUrl: string) => {
      const rewrittenUrl = buildProxyUrl({
        requestUrl: params.requestUrl,
        targetUrl: rawUrl,
        baseUrl: params.baseUrl,
        env: params.env,
      });
      return rewrittenUrl === rawUrl
        ? match
        : `url(${quote}${rewrittenUrl}${quote})`;
    })
    .replace(
      STYLE_IMPORT_PATTERN,
      (
        match,
        quote: string | undefined,
        quotedUrl: string | undefined,
        unquotedUrl: string | undefined,
      ) => {
        const rawUrl = quotedUrl ?? unquotedUrl;
        if (!rawUrl) {
          return match;
        }
        const rewrittenUrl = buildProxyUrl({
          requestUrl: params.requestUrl,
          targetUrl: rawUrl,
          baseUrl: params.baseUrl,
          env: params.env,
        });
        if (rewrittenUrl === rawUrl) {
          return match;
        }
        return quote
          ? `@import ${quote}${rewrittenUrl}${quote}`
          : `@import url(${rewrittenUrl})`;
      },
    );

const rewriteSrcset = (params: {
  value: string;
  requestUrl: URL;
  baseUrl: string;
  env: ViewerProxyEnv;
}): string =>
  params.value
    .split(",")
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed || trimmed.toLowerCase().startsWith("data:")) {
        return candidate;
      }

      const [rawUrl, ...descriptor] = trimmed.split(/\s+/);
      const rewrittenUrl = buildProxyUrl({
        requestUrl: params.requestUrl,
        targetUrl: rawUrl,
        baseUrl: params.baseUrl,
        env: params.env,
      });
      return [rewrittenUrl, ...descriptor].join(" ");
    })
    .join(", ");

const escapeScriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c");

const escapeHtmlAttribute = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const getViewerContentRuntimeOrigin = (params: {
  env: ViewerProxyEnv;
  trustedParentOrigin: string | null;
}): string => params.trustedParentOrigin ?? getAppOrigin(params.env);

const buildViewerContentRuntimeInjection = (params: {
  frameId: string;
  parentOrigin: string | null;
  sourceUrl: string;
  env: ViewerProxyEnv;
}): string => {
  const runtimeUrl = new URL(
    VIEWER_CONTENT_RUNTIME_PATH,
    `${getViewerContentRuntimeOrigin({
      env: params.env,
      trustedParentOrigin: params.parentOrigin,
    })}/`,
  ).toString();
  const configJson = escapeScriptJson({
    frameId: params.frameId,
    parentOrigin: params.parentOrigin,
    sourceUrl: params.sourceUrl,
  });
  return [
    `<meta name="${VIEWER_SOURCE_URL_META_NAME}" content="${escapeHtmlAttribute(params.sourceUrl)}">`,
    `<script data-memex-viewer-content-config="">window.${VIEWER_CONTENT_BRIDGE_CONFIG_GLOBAL}=${configJson};</script>`,
    `<script data-memex-viewer-content-runtime="" src="${escapeHtmlAttribute(runtimeUrl)}" async></script>`,
  ].join("");
};

class UrlAttributeRewriter {
  constructor(
    private readonly params: {
      requestUrl: URL;
      baseUrl: string;
      env: ViewerProxyEnv;
    },
  ) {}

  element(element: HTMLRewriterElement): void {
    const tagName = element.tagName.toLowerCase();
    if (
      tagName === "meta" &&
      (element.getAttribute("http-equiv")?.toLowerCase().trim() ===
        "content-security-policy" ||
        element.getAttribute("name")?.toLowerCase().trim() ===
          VIEWER_SOURCE_URL_META_NAME)
    ) {
      element.remove();
      return;
    }

    if (tagName === "form") {
      element.setAttribute("method", "get");
    }

    const urlAttributes = URL_ATTRIBUTES_BY_TAG[tagName] ?? [];
    for (const attributeName of urlAttributes) {
      const value = element.getAttribute(attributeName);
      if (!value) {
        continue;
      }
      element.setAttribute(
        attributeName,
        buildProxyUrl({
          ...this.params,
          targetUrl: value,
          decodeHtmlEntities: true,
        }),
      );
    }

    const srcsetAttributes = SRCSET_ATTRIBUTES_BY_TAG[tagName] ?? [];
    for (const attributeName of srcsetAttributes) {
      const value = element.getAttribute(attributeName);
      if (!value) {
        continue;
      }
      element.setAttribute(
        attributeName,
        rewriteSrcset({
          ...this.params,
          value,
        }),
      );
    }

    const style = element.getAttribute("style");
    if (style) {
      element.setAttribute(
        "style",
        rewriteStyleUrls({
          ...this.params,
          value: style,
        }),
      );
    }
  }
}

class StyleTextRewriter {
  private buffer = "";

  constructor(
    private readonly params: {
      requestUrl: URL;
      baseUrl: string;
      env: ViewerProxyEnv;
    },
  ) {}

  text(text: HTMLRewriterText): void {
    this.buffer += text.text;
    if (!text.lastInTextNode) {
      text.replace("");
      return;
    }

    text.replace(
      rewriteStyleUrls({
        ...this.params,
        value: this.buffer,
      }),
    );
    this.buffer = "";
  }
}

class BridgeInjector {
  private injected = false;

  constructor(private readonly script: string) {}

  element(element: HTMLRewriterElement): void {
    if (this.injected) {
      return;
    }
    this.injected = true;
    element.append(this.script, { html: true });
  }
}

const getTrustedParentOrigin = (
  requestUrl: URL,
  env: ViewerProxyEnv,
): string | null => {
  const parentOrigin = requestUrl.searchParams.get("parentOrigin")?.trim();
  if (!parentOrigin) {
    return null;
  }

  try {
    const normalized = normalizeOrigin(new URL(parentOrigin).origin);
    return getAllowedParentOrigins(env).has(normalized) ? normalized : null;
  } catch {
    return null;
  }
};

export const transformHtmlResponse = (params: {
  response: Response;
  requestUrl: URL;
  finalUrl: URL;
  env: ViewerProxyEnv;
}): Response => {
  const baseParams = {
    requestUrl: params.requestUrl,
    baseUrl: params.finalUrl.toString(),
    env: params.env,
  };
  const bridgeScript = buildViewerContentRuntimeInjection({
    frameId:
      params.requestUrl.searchParams.get("frameId") ??
      params.requestUrl.searchParams.get("bridgeId") ??
      "",
    parentOrigin: getTrustedParentOrigin(params.requestUrl, params.env),
    sourceUrl: params.finalUrl.toString(),
    env: params.env,
  });
  const bridgeInjector = new BridgeInjector(bridgeScript);

  return new HTMLRewriter()
    .on("*", new UrlAttributeRewriter(baseParams))
    .on("style", new StyleTextRewriter(baseParams))
    .on("head", bridgeInjector)
    .on("body", bridgeInjector)
    .transform(params.response);
};
