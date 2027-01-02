import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  createExternalHttpReplay,
  type ExternalHttpCapture,
} from "../../core/tests/external-http-replay";
import { YoutubeService } from "../services/youtube-service";
import { checkYoutubeVideoAvailability } from "./youtube-video-availability";

type CapturedVideo = {
  oembed: { status: number; contentType: string; body: string };
  watch: { status: number; contentType: string; body: string };
};

const capturesFile = JSON.parse(
  readFileSync(
    resolve(__dirname, "../testing/youtube-video-availability-captures.json"),
    "utf8",
  ),
) as {
  provenance: ExternalHttpCapture["provenance"];
  videos: Record<string, CapturedVideo>;
};

const OEMBED_HEADERS = {
  accept: "application/json",
  "accept-language": "en-US,en;q=0.9",
};

const WATCH_HEADERS = {
  accept: "text/html,application/xhtml+xml",
  "accept-language": "en-US,en;q=0.9",
};

const FAST_OPTIONS = {
  maxAttempts: 3,
  requestTimeoutMs: 250,
  initialRetryDelayMs: 0,
};

function oembedUrl(videoId: string): string {
  return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
}

function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`;
}

function capturedOembed(videoId: string): ExternalHttpCapture {
  const { oembed } = capturesFile.videos[videoId];
  return {
    provenance: capturesFile.provenance,
    request: {
      method: "GET",
      url: oembedUrl(videoId),
      headers: OEMBED_HEADERS,
      body: null,
    },
    outcome: {
      type: "response",
      status: oembed.status,
      headers: { "content-type": oembed.contentType },
      body: oembed.body,
    },
  };
}

function capturedWatch(videoId: string): ExternalHttpCapture {
  const { watch } = capturesFile.videos[videoId];
  return {
    provenance: capturesFile.provenance,
    request: {
      method: "GET",
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      body: null,
    },
    outcome: {
      type: "response",
      status: watch.status,
      headers: { "content-type": watch.contentType },
      body: watch.body,
    },
  };
}

const SIMULATED_PROVENANCE: ExternalHttpCapture["provenance"] = {
  source: "Simulated failure written for this test, not a YouTube recording.",
  provider: "youtube",
  capturedAt: "2027-01-01T00:00:00Z",
  redactions: [],
};

function customCapture(params: {
  url: string;
  headers: Record<string, string>;
  status: number;
  contentType?: string;
  body: string;
}): ExternalHttpCapture {
  return {
    provenance: SIMULATED_PROVENANCE,
    request: {
      method: "GET",
      url: params.url,
      headers: params.headers,
      body: null,
    },
    outcome: {
      type: "response",
      status: params.status,
      headers: {
        "content-type": params.contentType ?? "text/html; charset=utf-8",
      },
      body: params.body,
    },
  };
}

describe("checkYoutubeVideoAvailability", () => {
  it("returns available from oEmbed 200 without fetching the watch page", async () => {
    const replay = createExternalHttpReplay([capturedOembed("8ktONdU_wXU")]);

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability("8ktONdU_wXU", {
        fetch: replay.fetch,
        ...FAST_OPTIONS,
      }),
    );

    expect(result).toEqual({ status: "available" });
    replay.assertExhausted();
  });

  it("treats the age-restricted live video AB3gnLPHiYg as available from oEmbed and from watch page", async () => {
    const oembedReplay = createExternalHttpReplay([
      capturedOembed("AB3gnLPHiYg"),
    ]);
    await expect(
      Effect.runPromise(
        checkYoutubeVideoAvailability("AB3gnLPHiYg", {
          fetch: oembedReplay.fetch,
          ...FAST_OPTIONS,
        }),
      ),
    ).resolves.toEqual({ status: "available" });
    oembedReplay.assertExhausted();

    // Even if oEmbed is unavailable (503), LOGIN_REQUIRED age check is still live.
    const watchFallbackReplay = createExternalHttpReplay([
      customCapture({
        url: oembedUrl("AB3gnLPHiYg"),
        headers: OEMBED_HEADERS,
        status: 503,
        contentType: "text/plain",
        body: "Service Unavailable",
      }),
      customCapture({
        url: oembedUrl("AB3gnLPHiYg"),
        headers: OEMBED_HEADERS,
        status: 503,
        contentType: "text/plain",
        body: "Service Unavailable",
      }),
      capturedWatch("AB3gnLPHiYg"),
    ]);
    await expect(
      Effect.runPromise(
        checkYoutubeVideoAvailability("AB3gnLPHiYg", {
          fetch: watchFallbackReplay.fetch,
          maxAttempts: 2,
          requestTimeoutMs: 250,
          initialRetryDelayMs: 0,
        }),
      ),
    ).resolves.toEqual({ status: "available" });
    watchFallbackReplay.assertExhausted();
  });

  it.each([
    ["6PG6WEF716o", "private"],
    ["C2BCjDeKJ8Y", "removed"],
    ["bFGhMBUORx8", "removed"],
    ["RhacIVS9-QY", "not_found"],
  ] as const)(
    "confirms unavailable video %s with reason %s using oEmbed and watch page",
    async (videoId, expectedReason) => {
      const replay = createExternalHttpReplay([
        capturedOembed(videoId),
        capturedWatch(videoId),
      ]);

      const result = await Effect.runPromise(
        new YoutubeService({ fetch: replay.fetch }).checkVideoAvailability(
          videoId,
          FAST_OPTIONS,
        ),
      );

      expect(result).toEqual({
        status: "unavailable",
        reason: expectedReason,
      });
      replay.assertExhausted();
    },
  );

  it("returns unknown for a blocked 403 when the watch page does not confirm a private video", async () => {
    const videoId = "8ktONdU_wXU";
    const blockedWatch = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 403,
      body: "<html><body>Forbidden</body></html>",
    });
    const replay = createExternalHttpReplay([
      customCapture({
        url: oembedUrl(videoId),
        headers: OEMBED_HEADERS,
        status: 403,
        contentType: "text/plain",
        body: "Forbidden",
      }),
      blockedWatch,
      blockedWatch,
      blockedWatch,
    ]);

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability(videoId, {
        fetch: replay.fetch,
        ...FAST_OPTIONS,
      }),
    );

    expect(result).toEqual({ status: "unknown" });
    replay.assertExhausted();
  });

  it("returns unknown for a general unavailable page unless oEmbed reports the video missing", async () => {
    const replay = createExternalHttpReplay([
      customCapture({
        url: oembedUrl("RhacIVS9-QY"),
        headers: OEMBED_HEADERS,
        status: 503,
        contentType: "text/plain",
        body: "Service Unavailable",
      }),
      capturedWatch("RhacIVS9-QY"),
    ]);

    await expect(
      Effect.runPromise(
        checkYoutubeVideoAvailability("RhacIVS9-QY", {
          fetch: replay.fetch,
          ...FAST_OPTIONS,
          maxAttempts: 1,
        }),
      ),
    ).resolves.toEqual({ status: "unknown" });
    replay.assertExhausted();
  });

  it("returns available when oEmbed returns 403 or 401 but the watch page reports OK", async () => {
    for (const status of [403, 401]) {
      const replay = createExternalHttpReplay([
        customCapture({
          url: oembedUrl("8ktONdU_wXU"),
          headers: OEMBED_HEADERS,
          status,
          contentType: "text/plain",
          body: "Blocked",
        }),
        capturedWatch("8ktONdU_wXU"),
      ]);

      await expect(
        Effect.runPromise(
          checkYoutubeVideoAvailability("8ktONdU_wXU", {
            fetch: replay.fetch,
            ...FAST_OPTIONS,
          }),
        ),
      ).resolves.toEqual({ status: "available" });
      replay.assertExhausted();
    }
  });

  it("retries 429 responses a bounded number of times and returns unknown when rate-limited", async () => {
    const videoId = "8ktONdU_wXU";
    const oembed429 = customCapture({
      url: oembedUrl(videoId),
      headers: OEMBED_HEADERS,
      status: 429,
      contentType: "text/plain",
      body: "Too Many Requests",
    });
    const watch429 = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 429,
      contentType: "text/plain",
      body: "Too Many Requests",
    });
    const replay = createExternalHttpReplay([
      oembed429,
      oembed429,
      oembed429,
      watch429,
      watch429,
      watch429,
    ]);

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability(videoId, {
        fetch: replay.fetch,
        ...FAST_OPTIONS,
      }),
    );

    expect(result).toEqual({ status: "unknown" });
    replay.assertExhausted();
  });

  it("recovers when a transient 429 succeeds on retry", async () => {
    const videoId = "8ktONdU_wXU";
    const replay = createExternalHttpReplay([
      customCapture({
        url: oembedUrl(videoId),
        headers: OEMBED_HEADERS,
        status: 429,
        contentType: "text/plain",
        body: "Too Many Requests",
      }),
      capturedOembed(videoId),
    ]);

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability(videoId, {
        fetch: replay.fetch,
        ...FAST_OPTIONS,
      }),
    );

    expect(result).toEqual({ status: "available" });
    replay.assertExhausted();
  });

  it("aborts timed-out requests, retries bounded times, and returns unknown", async () => {
    let attempts = 0;
    let abortedCount = 0;
    const hangingFetch: typeof globalThis.fetch = (_input, init) => {
      attempts += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortedCount += 1;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability("8ktONdU_wXU", {
        fetch: hangingFetch,
        maxAttempts: 2,
        requestTimeoutMs: 25,
        initialRetryDelayMs: 0,
      }),
    );

    expect(result).toEqual({ status: "unknown" });
    expect(attempts).toBe(4);
    expect(abortedCount).toBe(4);
  });

  it("stops a slow check at its total limit and returns unknown", async () => {
    let aborted = false;
    const hangingFetch: typeof globalThis.fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });

    const result = await Effect.runPromise(
      checkYoutubeVideoAvailability("8ktONdU_wXU", {
        fetch: hangingFetch,
        requestTimeoutMs: 60_000,
        totalTimeoutMs: 25,
      }),
    );

    expect(result).toEqual({ status: "unknown" });
    expect(aborted).toBe(true);
  });

  it("never marks bot checks, consent pages, region limits, or unparseable pages as unavailable", async () => {
    const videoId = "6PG6WEF716o";
    const botWatch = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 200,
      body: '<!DOCTYPE html><html><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm you’re not a bot"}};</script></html>',
    });
    const consentWatch = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 200,
      body: "<!DOCTYPE html><html><head><title>Before you continue to YouTube</title></head><body>consent.youtube.com</body></html>",
    });
    const unparseableWatch = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 200,
      body: "<!DOCTYPE html><html><script>var ytInitialPlayerResponse = {broken",
    });
    const regionWatch = customCapture({
      url: watchUrl(videoId),
      headers: WATCH_HEADERS,
      status: 200,
      body: '<!DOCTYPE html><html><script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"UNPLAYABLE","reason":"The uploader has not made this video available in your country"}};</script></html>',
    });

    for (const watch of [botWatch, consentWatch, unparseableWatch]) {
      const replay = createExternalHttpReplay([
        capturedOembed(videoId),
        watch,
        watch,
      ]);
      await expect(
        Effect.runPromise(
          checkYoutubeVideoAvailability(videoId, {
            fetch: replay.fetch,
            maxAttempts: 2,
            requestTimeoutMs: 250,
            initialRetryDelayMs: 0,
          }),
        ),
      ).resolves.toEqual({ status: "unknown" });
      replay.assertExhausted();
    }

    const regionReplay = createExternalHttpReplay([
      capturedOembed(videoId),
      regionWatch,
    ]);
    await expect(
      Effect.runPromise(
        checkYoutubeVideoAvailability(videoId, {
          fetch: regionReplay.fetch,
          maxAttempts: 2,
          requestTimeoutMs: 250,
          initialRetryDelayMs: 0,
        }),
      ),
    ).resolves.toEqual({ status: "unknown" });
    regionReplay.assertExhausted();
  });

  it("returns unknown without fetching when videoId is blank", async () => {
    const fetchSpy = vi.fn();
    await expect(
      Effect.runPromise(
        checkYoutubeVideoAvailability("   ", {
          fetch: fetchSpy as never,
          ...FAST_OPTIONS,
        }),
      ),
    ).resolves.toEqual({ status: "unknown" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
