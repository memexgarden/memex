import { Effect } from "effect";
import { isWikipediaArticleUrl } from "@app/common/features/core/utils/content/extract-publish-date-from-document";
import { normalizePublishedAt } from "@app/common/features/core/utils/content/normalize-published-at";
import { WebFetchFailedError, type FetchedPublicUrlContent } from "../types";
import { attempt } from "../../core/utils/attempt";
import { cleanHtmlForSave } from "./clean-html-for-save";
import { extractDescriptionFromHtml } from "./extract-description-from-html";
import { extractFaviconFromHtml } from "./extract-favicon-from-html";
import { extractPublishedAtFromHtml } from "./extract-published-at-from-html";
import { extractSocialPreviewImageFromHtml } from "./extract-social-preview-image-from-html";
import { extractTitleFromHtml } from "./extract-title-from-html";
import { readFirecrawlErrorCode } from "./firecrawl-failure";
import { resolveFirstHtmlUrl } from "./resolve-first-html-url";

type FirecrawlScrapeResponse = {
  success?: boolean;
  data?: {
    rawHtml?: unknown;
    html?: unknown;
    metadata?: {
      statusCode?: unknown;
      sourceURL?: unknown;
      url?: unknown;
      title?: unknown;
      description?: unknown;
      ogImage?: unknown;
      image?: unknown;
      favicon?: unknown;
      faviconUrl?: unknown;
      publishedTime?: unknown;
      publishedDate?: unknown;
    };
  };
  code?: unknown;
  error?: unknown;
  message?: unknown;
};

export function parseFirecrawlResponse(
  response: Response,
  url: string,
): Effect.Effect<FetchedPublicUrlContent, unknown> {
  return Effect.gen(function* () {
    const parsed = (yield* attempt(() =>
      response.json(),
    )) as FirecrawlScrapeResponse;
    const rawHtml =
      typeof parsed.data?.rawHtml === "string"
        ? parsed.data.rawHtml
        : typeof parsed.data?.html === "string"
          ? parsed.data.html
          : "";

    if (!rawHtml.trim()) {
      const errorMessage =
        typeof parsed.error === "string"
          ? parsed.error
          : typeof parsed.message === "string"
            ? parsed.message
            : "Firecrawl scrape did not return rawHtml";
      return yield* Effect.fail(
        new WebFetchFailedError(errorMessage, undefined, "provider", {
          reasonCode: "provider_failed",
          providerCode: readFirecrawlErrorCode(parsed.code),
        }),
      );
    }

    const metadata = parsed.data?.metadata;
    const status =
      typeof metadata?.statusCode === "number"
        ? metadata.statusCode
        : undefined;
    if (parsed.success === false || (status !== undefined && status >= 400)) {
      return yield* Effect.fail(
        new WebFetchFailedError(
          "Firecrawl did not retrieve a successful page response",
          status,
          "origin",
        ),
      );
    }
    const resolvedUrl =
      typeof metadata?.sourceURL === "string"
        ? metadata.sourceURL
        : typeof metadata?.url === "string"
          ? metadata.url
          : url;
    const title =
      typeof metadata?.title === "string"
        ? metadata.title
        : extractTitleFromHtml(rawHtml);
    const description =
      typeof metadata?.description === "string"
        ? metadata.description
        : extractDescriptionFromHtml(rawHtml);
    const imageUrl =
      resolveFirstHtmlUrl(resolvedUrl, metadata?.ogImage, metadata?.image) ??
      extractSocialPreviewImageFromHtml(rawHtml, resolvedUrl);
    const faviconUrl =
      resolveFirstHtmlUrl(
        resolvedUrl,
        metadata?.faviconUrl,
        metadata?.favicon,
      ) ?? extractFaviconFromHtml(rawHtml, resolvedUrl);
    const extractedPublishedAt = yield* attempt(() =>
      extractPublishedAtFromHtml(rawHtml, resolvedUrl),
    );
    const publishedAt = isWikipediaArticleUrl(resolvedUrl)
      ? extractedPublishedAt
      : (normalizePublishedAt(
          typeof metadata?.publishedTime === "string"
            ? metadata.publishedTime
            : typeof metadata?.publishedDate === "string"
              ? metadata.publishedDate
              : undefined,
        ) ?? extractedPublishedAt);

    const cleanedHtml = yield* attempt(() => cleanHtmlForSave(rawHtml));

    return {
      url: resolvedUrl,
      bytes: new TextEncoder().encode(cleanedHtml),
      status,
      contentType: "text/html",
      html: cleanedHtml,
      title,
      description,
      image_url: imageUrl,
      favicon_url: faviconUrl,
      published_at: publishedAt,
    };
  }).pipe(
    // HTML that an extractor cannot read fails the scrape, as any other error.
    Effect.catchDefect((defect) => Effect.fail(defect)),
  );
}
