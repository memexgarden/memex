import { Effect, Schedule } from "effect";
import type {
  YoutubeVideoAvailability,
  YoutubeVideoAvailabilityOptions,
  YoutubeVideoUnavailableReason,
} from "../types";

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
// A person can wait for this save, so a slow YouTube must not hold it for long.
const DEFAULT_TOTAL_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_INITIAL_RETRY_DELAY_MS = 200;

const OEMBED_HEADERS: Record<string, string> = {
  accept: "application/json",
  "accept-language": "en-US,en;q=0.9",
};

const WATCH_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml",
  "accept-language": "en-US,en;q=0.9",
};

type OembedProbeResult =
  | { kind: "available" }
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | { kind: "ambiguous" }
  | { kind: "transient" };

type WatchProbeResult =
  | { kind: "available" }
  | { kind: "unavailable"; reason: YoutubeVideoUnavailableReason }
  | { kind: "ambiguous" }
  | { kind: "transient" };

class RetryableProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableProbeError";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function oembedUrl(videoId: string): string {
  const watchTarget = `https://www.youtube.com/watch?v=${videoId}`;
  return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchTarget)}`;
}

function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`;
}

function isConsentOrSorryUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.startsWith("consent.") ||
      parsed.pathname.startsWith("/sorry")
    );
  } catch {
    return false;
  }
}

function parseOembedResponse(
  response: Response,
  body: string,
): OembedProbeResult {
  if (isConsentOrSorryUrl(response.url)) {
    return { kind: "transient" };
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (response.status === 200) {
    try {
      const parsed = asRecord(JSON.parse(body));
      const title =
        typeof parsed?.title === "string" ? parsed.title.trim() : "";
      const isYoutubeVideo =
        parsed?.type === "video" || parsed?.provider_name === "YouTube";
      if (title.length > 0 && isYoutubeVideo) {
        return { kind: "available" };
      }
    } catch {
      return { kind: "transient" };
    }
    return { kind: "transient" };
  }
  if (response.status === 404) {
    // A proxy or Google HTML 404 page is not YouTube's oEmbed not-found reply.
    if (contentType.includes("text/html") || body.trimStart().startsWith("<")) {
      return { kind: "transient" };
    }
    return { kind: "not_found" };
  }
  if (response.status === 403) {
    return { kind: "forbidden" };
  }
  if (response.status === 400 || response.status === 401) {
    return { kind: "ambiguous" };
  }
  if (
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500
  ) {
    return { kind: "transient" };
  }
  return { kind: "ambiguous" };
}

function extractBalancedJsonObject(
  source: string,
  openBraceIndex: number,
): string | null {
  if (source[openBraceIndex] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

function extractPlayabilityStatus(
  html: string,
): Record<string, unknown> | null {
  const playerPatterns = [
    /\bytInitialPlayerResponse\s*=\s*(?=\{)/g,
    /\[\s*["']ytInitialPlayerResponse["']\s*\]\s*=\s*(?=\{)/g,
  ];
  for (const pattern of playerPatterns) {
    for (const match of html.matchAll(pattern)) {
      const start = (match.index ?? 0) + match[0].length;
      const jsonText = extractBalancedJsonObject(html, start);
      if (!jsonText) continue;
      try {
        const parsed = asRecord(JSON.parse(jsonText));
        const playability = asRecord(parsed?.playabilityStatus);
        if (playability && typeof playability.status === "string") {
          return playability;
        }
      } catch {
        continue;
      }
    }
  }
  return null;
}

function readRunsOrSimpleText(value: unknown): string[] {
  const record = asRecord(value);
  if (!record) return [];
  const texts: string[] = [];
  if (typeof record.simpleText === "string" && record.simpleText.trim()) {
    texts.push(record.simpleText.trim());
  }
  if (typeof record.content === "string" && record.content.trim()) {
    texts.push(record.content.trim());
  }
  if (Array.isArray(record.runs)) {
    const joined = record.runs
      .map((run) => {
        const runRecord = asRecord(run);
        return typeof runRecord?.text === "string" ? runRecord.text : "";
      })
      .join("")
      .trim();
    if (joined) texts.push(joined);
  }
  return texts;
}

function collectPlayabilityTexts(playability: Record<string, unknown>): {
  reason: string;
  allTexts: string[];
} {
  const texts: string[] = [];
  const reason =
    typeof playability.reason === "string" ? playability.reason.trim() : "";
  if (reason) texts.push(reason);

  if (Array.isArray(playability.messages)) {
    for (const message of playability.messages) {
      if (typeof message === "string" && message.trim()) {
        texts.push(message.trim());
      }
    }
  }
  texts.push(...readRunsOrSimpleText(playability.subreason));

  const errorScreen = asRecord(playability.errorScreen);
  const interstitial = asRecord(
    asRecord(asRecord(errorScreen?.playerInterstitialRenderer)?.content)
      ?.interstitialViewModel,
  );
  if (interstitial) {
    texts.push(...readRunsOrSimpleText(interstitial.title));
    texts.push(...readRunsOrSimpleText(interstitial.description));
  }
  const errorRenderer = asRecord(errorScreen?.playerErrorMessageRenderer);
  if (errorRenderer) {
    texts.push(...readRunsOrSimpleText(errorRenderer.reason));
    texts.push(...readRunsOrSimpleText(errorRenderer.subreason));
  }
  return { reason, allTexts: texts };
}

const BOT_CHECK_PATTERN = /\bnot a bot\b/i;
const AGE_CHECK_PATTERN =
  /confirm your age|inappropriate for some users|\bage[- ]restricted\b/i;
const PRIVATE_VIDEO_PATTERN = /\bprivate video\b/i;
const NON_PERMANENT_ERROR_PATTERN =
  /not a bot|consent|in your country|your country|your region|confirm your age|try again|temporarily|something went wrong|an error occurred/i;
const REMOVED_VIDEO_PATTERN =
  /has been removed|account associated with this video has been terminated|uploader has closed their youtube account|no longer available due to a copyright claim/i;
const UNAVAILABLE_VIDEO_PATTERN =
  /^(?:this )?video is unavailable$|^video unavailable$|video isn['’]t available anymore/i;

function classifyPlayabilityStatus(
  playability: Record<string, unknown>,
): WatchProbeResult {
  const status =
    typeof playability.status === "string" ? playability.status.trim() : "";
  if (
    status === "OK" ||
    status === "LIVE_STREAM_OFFLINE" ||
    status === "CONTENT_CHECK_REQUIRED" ||
    status === "AGE_CHECK_REQUIRED"
  ) {
    return { kind: "available" };
  }

  const { reason, allTexts } = collectPlayabilityTexts(playability);

  if (status === "LOGIN_REQUIRED") {
    if (allTexts.some((text) => BOT_CHECK_PATTERN.test(text))) {
      return { kind: "transient" };
    }
    if (
      playability.desktopLegacyAgeGateReason != null ||
      allTexts.some((text) => AGE_CHECK_PATTERN.test(text))
    ) {
      return { kind: "available" };
    }
    if (
      PRIVATE_VIDEO_PATTERN.test(reason) ||
      allTexts.some((text) => PRIVATE_VIDEO_PATTERN.test(text))
    ) {
      return { kind: "unavailable", reason: "private" };
    }
    return { kind: "ambiguous" };
  }

  if (status === "UNPLAYABLE") {
    return { kind: "ambiguous" };
  }

  if (status === "ERROR") {
    if (allTexts.some((text) => NON_PERMANENT_ERROR_PATTERN.test(text))) {
      return { kind: "transient" };
    }
    if (allTexts.some((text) => REMOVED_VIDEO_PATTERN.test(text))) {
      return { kind: "unavailable", reason: "removed" };
    }
    if (
      UNAVAILABLE_VIDEO_PATTERN.test(reason) ||
      allTexts.some((text) => UNAVAILABLE_VIDEO_PATTERN.test(text))
    ) {
      return { kind: "unavailable", reason: "not_found" };
    }
    return { kind: "ambiguous" };
  }

  return { kind: "ambiguous" };
}

function parseWatchResponse(
  response: Response,
  body: string,
): WatchProbeResult {
  if (isConsentOrSorryUrl(response.url) || response.status !== 200) {
    return { kind: "transient" };
  }
  const playability = extractPlayabilityStatus(body);
  if (!playability) {
    return { kind: "transient" };
  }
  return classifyPlayabilityStatus(playability);
}

function runBoundedProbe<T extends { kind: string }>(params: {
  fetch: typeof globalThis.fetch;
  url: string;
  headers: Record<string, string>;
  parse: (response: Response, body: string) => T;
  requestTimeoutMs: number;
  maxAttempts: number;
  initialRetryDelayMs: number;
}): Effect.Effect<T | { kind: "transient" }> {
  const {
    fetch: fetchImpl,
    url,
    headers,
    parse,
    requestTimeoutMs,
    maxAttempts,
    initialRetryDelayMs,
  } = params;

  const singleAttempt = Effect.tryPromise({
    try: async (signal) => {
      const response = await fetchImpl(url, { headers, signal });
      const body = await response.text();
      return parse(response, body);
    },
    catch: (error) =>
      new RetryableProbeError(
        error instanceof Error ? error.message : String(error),
      ),
  }).pipe(
    Effect.timeoutOrElse({
      duration: requestTimeoutMs,
      orElse: () => Effect.fail(new RetryableProbeError("Request timed out")),
    }),
    Effect.flatMap((result) =>
      result.kind === "transient"
        ? Effect.fail(new RetryableProbeError("Transient YouTube response"))
        : Effect.succeed(result),
    ),
  );

  const retryTimes = Math.max(0, maxAttempts - 1);
  const retried =
    retryTimes === 0
      ? singleAttempt
      : singleAttempt.pipe(
          Effect.retry(
            initialRetryDelayMs > 0
              ? {
                  times: retryTimes,
                  schedule: Schedule.exponential(initialRetryDelayMs),
                }
              : { times: retryTimes },
          ),
        );

  return retried.pipe(
    Effect.catch(() => Effect.succeed({ kind: "transient" as const })),
  );
}

export function checkYoutubeVideoAvailability(
  videoId: string,
  deps: { fetch: typeof globalThis.fetch } & YoutubeVideoAvailabilityOptions,
): Effect.Effect<YoutubeVideoAvailability> {
  const trimmedId = videoId.trim();
  if (!trimmedId) {
    return Effect.succeed({ status: "unknown" });
  }
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const initialRetryDelayMs =
    deps.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_DELAY_MS;

  const check: Effect.Effect<YoutubeVideoAvailability> = Effect.gen(
    function* () {
      const oembed = yield* runBoundedProbe({
        fetch: deps.fetch,
        url: oembedUrl(trimmedId),
        headers: OEMBED_HEADERS,
        parse: parseOembedResponse,
        requestTimeoutMs,
        maxAttempts,
        initialRetryDelayMs,
      });
      if (oembed.kind === "available") {
        return { status: "available" };
      }

      // Confirm unavailable states from the watch page so server-side blocks
      // (such as a 403 or transient oEmbed glitch) never mark a live video gone.
      const watch = yield* runBoundedProbe({
        fetch: deps.fetch,
        url: watchUrl(trimmedId),
        headers: WATCH_HEADERS,
        parse: parseWatchResponse,
        requestTimeoutMs,
        maxAttempts,
        initialRetryDelayMs,
      });
      if (watch.kind === "available") {
        return { status: "available" };
      }
      // The page names a private or removed video. Its general "Video unavailable"
      // can also come from a block, so oEmbed must report the video missing too.
      if (
        watch.kind === "unavailable" &&
        (watch.reason !== "not_found" || oembed.kind === "not_found")
      ) {
        return { status: "unavailable", reason: watch.reason };
      }
      return { status: "unknown" };
    },
  );
  return check.pipe(
    Effect.timeoutOrElse({
      duration: deps.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
      orElse: () =>
        Effect.succeed<YoutubeVideoAvailability>({ status: "unknown" }),
    }),
  );
}
