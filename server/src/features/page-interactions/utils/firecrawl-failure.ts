import { Effect } from "effect";
import { attempt } from "../../core/utils/attempt";

const RETRY_DELAY_MS = 1_000;
// Firecrawl counts requests per minute, so it asks for a wait of up to a minute.
const MAX_RETRY_DELAY_MS = 75_000;
const ERROR_BODY_TIMEOUT_MS = 2_000;
const TEMPORARY_STATUSES = new Set([429, 500, 502, 503, 504]);

// Firecrawl sends these with status 500 although the page is the cause. Its
// error reference does not list them all. They are in
// apps/api/src/scraper/scrapeURL/error.ts of firecrawl/firecrawl.
const PAGE_FAILURE_CODES = new Set([
  "SCRAPE_ALL_ENGINES_FAILED",
  "SCRAPE_DOCUMENT_ANTIBOT_ERROR",
  "SCRAPE_DOCUMENT_PREFETCH_FAILED",
  "SCRAPE_PDF_ANTIBOT_ERROR",
  "SCRAPE_PDF_INSUFFICIENT_TIME_ERROR",
  "SCRAPE_PDF_PREFETCH_FAILED",
  "SCRAPE_SITE_ERROR",
  "SCRAPE_SITE_RESTRICTION_BLOCKED",
  "SCRAPE_SSL_ERROR",
  "SCRAPE_UNSUPPORTED_FILE_ERROR",
]);
// The one kind of SCRAPE_SITE_ERROR that is a fault of Firecrawl's own proxy.
const PROXY_FAILURE_CODES = new Set([
  "ERR_PROXY_CONNECTION_FAILED",
  "ERR_TUNNEL_CONNECTION_FAILED",
]);

// The start of each SCRAPE_SITE_ERROR text. A page address can hold a similar
// word, so only this place in the text counts.
const BROWSER_ERROR =
  /^The URL failed to load in the browser with error code "(ERR_[A-Z0-9_]{1,60})"/;

export class FirecrawlRequestError extends Error {
  constructor(
    readonly status: number,
    private readonly code: string | undefined,
    /** The browser error that Firecrawl names in the text of its error. */
    private readonly browserCode: string | undefined,
    private readonly retryAfterMs: number | undefined,
  ) {
    super(`Firecrawl scrape failed with status ${status}`);
    this.name = "FirecrawlRequestError";
  }

  /** Has no text of the provider, because that can quote the page. */
  get providerError(): string {
    return (
      [this.code, this.browserCode].filter(Boolean).join(" ") || "NO_ERROR_CODE"
    );
  }

  /** Undefined when a second request cannot help or must wait too long. */
  get retryDelayMs(): number | undefined {
    const isPageFailure =
      PAGE_FAILURE_CODES.has(this.code ?? "") &&
      !PROXY_FAILURE_CODES.has(this.browserCode ?? "");
    if (!TEMPORARY_STATUSES.has(this.status) || isPageFailure) return undefined;
    const delayMs = this.retryAfterMs ?? RETRY_DELAY_MS + Math.random() * 500;
    return delayMs <= MAX_RETRY_DELAY_MS ? delayMs : undefined;
  }
}

export function readFirecrawlErrorCode(code: unknown): string | undefined {
  return typeof code === "string" && /^\w{1,64}$/.test(code) ? code : undefined;
}

function readRetryAfterMs(response: Response): number | undefined {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (!retryAfter) return undefined;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const retryAt = Date.parse(retryAfter);
  return Number.isFinite(retryAt)
    ? Math.max(0, retryAt - Date.now())
    : undefined;
}

/**
 * A gateway can answer without JSON, or not end its answer. The status is then
 * all that is known.
 */
export function readFirecrawlFailure(
  response: Response,
): Effect.Effect<FirecrawlRequestError> {
  // Read first, because a date in the header comes closer during the read.
  const retryAfterMs = readRetryAfterMs(response);
  const isWaitTooLong =
    retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_DELAY_MS;
  const body = attempt(() => response.json());
  // The failure is certain then, and the body only adds its code to the log.
  return (
    isWaitTooLong ? Effect.timeout(body, ERROR_BODY_TIMEOUT_MS) : body
  ).pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((body: unknown) => {
      const { code, error } = (body ?? {}) as Record<string, unknown>;
      return new FirecrawlRequestError(
        response.status,
        readFirecrawlErrorCode(code),
        typeof error === "string" ? error.match(BROWSER_ERROR)?.[1] : undefined,
        retryAfterMs,
      );
    }),
  );
}
