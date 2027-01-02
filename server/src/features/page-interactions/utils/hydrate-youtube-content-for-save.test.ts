import { YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE } from "@app/common/features/youtube/types";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  createExternalHttpReplay,
  type ExternalHttpCapture,
} from "../../core/tests/external-http-replay";
import { SocialContentProviderError } from "../../social-content/utils/provider-config";
import { YoutubeService } from "../../youtube/services/youtube-service";
import { YoutubeVideoUnavailableError } from "../../youtube/types";
import { hydrateYoutubeVideoForSave } from "./hydrate-youtube-content-for-save";

type CapturedVideo = {
  oembed: { status: number; contentType: string; body: string };
  watch: { status: number; contentType: string; body: string };
};

const capturesFile = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../youtube/testing/youtube-video-availability-captures.json",
    ),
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

function oembedCapture(videoId: string): ExternalHttpCapture {
  const { oembed } = capturesFile.videos[videoId];
  return {
    provenance: capturesFile.provenance,
    request: {
      method: "GET",
      url: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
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

function watchCapture(videoId: string): ExternalHttpCapture {
  const { watch } = capturesFile.videos[videoId];
  return {
    provenance: capturesFile.provenance,
    request: {
      method: "GET",
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`,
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

function runHydration(params: {
  videoId: string;
  youtube: YoutubeService;
  metadataEffect: Effect.Effect<Record<string, unknown>, unknown>;
  captureException: ReturnType<typeof vi.fn>;
}) {
  const deps = {
    services: {
      backendSentry: { captureException: params.captureException },
      youtube: params.youtube,
    },
    youtubeSaveEnrichmentWorkflow: {
      getYoutubeMetadataAndTranscriptForSave: () => params.metadataEffect,
    },
  } as never;

  return Effect.runPromise(
    hydrateYoutubeVideoForSave({
      payload: {
        data: {
          type: "youtube",
          external_id: params.videoId,
          url: `https://www.youtube.com/watch?v=${params.videoId}`,
        },
      },
      contentType: "youtube",
      entityData: { type: "youtube", external_id: params.videoId },
      externalId: params.videoId,
      existingEntity: null,
      authUserId: "user-1",
      saveReferencedContent: vi.fn() as never,
      deps,
    } as never),
  );
}

describe("hydrateYoutubeVideoForSave availability handling", () => {
  it.each([
    [
      "RhacIVS9-QY",
      "not_found",
      "This video is no longer available on YouTube.",
    ],
    ["6PG6WEF716o", "private", "This video is private on YouTube."],
    ["C2BCjDeKJ8Y", "removed", "This video has been removed from YouTube."],
  ] as const)(
    "fails with YoutubeVideoUnavailableError (%s -> %s) without leaking provider details",
    async (videoId, expectedReason, expectedMessage) => {
      const replay = createExternalHttpReplay([
        oembedCapture(videoId),
        watchCapture(videoId),
      ]);
      const captureException = vi.fn();
      const youtube = new YoutubeService({ fetch: replay.fetch });

      let caught: unknown;
      try {
        await runHydration({
          videoId,
          youtube,
          captureException,
          metadataEffect: Effect.fail(
            new SocialContentProviderError({
              code: "provider_unavailable",
              message: "Provider secret key-1234 rejected youtube-video",
            }),
          ),
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(YoutubeVideoUnavailableError);
      const unavailableError = caught as YoutubeVideoUnavailableError;
      expect(unavailableError.reason).toBe(expectedReason);
      expect(unavailableError.videoId).toBe(videoId);
      expect(unavailableError.errorCode).toBe(
        YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
      );
      expect(unavailableError.httpStatus).toBe(422);
      expect(unavailableError.message).toBe(expectedMessage);
      expect(unavailableError.message).not.toContain("key-1234");
      expect(captureException).not.toHaveBeenCalled();
      replay.assertExhausted();
    },
  );

  it("keeps the retryable message and Sentry report when YouTube confirms the video is live", async () => {
    const videoId = "AB3gnLPHiYg";
    const replay = createExternalHttpReplay([oembedCapture(videoId)]);
    const captureException = vi.fn();
    const providerFailure = new SocialContentProviderError({
      code: "provider_unavailable",
      message: "Provider secret key-9999 returned 503",
    });

    await expect(
      runHydration({
        videoId,
        youtube: new YoutubeService({ fetch: replay.fetch }),
        captureException,
        metadataEffect: Effect.fail(providerFailure),
      }),
    ).rejects.toThrow(
      "Couldn't save this video right now. Please try again later.",
    );

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      providerFailure,
      expect.objectContaining({
        extras: { externalId: videoId, userId: "user-1" },
      }),
    );
    replay.assertExhausted();
  });

  it("keeps the retryable message when YouTube availability is unknown", async () => {
    const videoId = "8ktONdU_wXU";
    const captureException = vi.fn();
    const checkVideoAvailability = vi.fn(() =>
      Effect.succeed({ status: "unknown" as const }),
    );
    const deps = {
      services: {
        backendSentry: { captureException },
        youtube: { checkVideoAvailability },
      },
      youtubeSaveEnrichmentWorkflow: {
        getYoutubeMetadataAndTranscriptForSave: () =>
          Effect.fail(
            new SocialContentProviderError({
              code: "provider_unavailable",
              message: "Upstream 503",
            }),
          ),
      },
    } as never;

    await expect(
      Effect.runPromise(
        hydrateYoutubeVideoForSave({
          payload: { data: { type: "youtube", external_id: videoId } },
          contentType: "youtube",
          entityData: { type: "youtube", external_id: videoId },
          externalId: videoId,
          existingEntity: null,
          authUserId: "user-1",
          saveReferencedContent: vi.fn() as never,
          deps,
        } as never),
      ),
    ).rejects.toThrow(
      "Couldn't save this video right now. Please try again later.",
    );
    expect(checkVideoAvailability).toHaveBeenCalledExactlyOnceWith(videoId);
    expect(captureException).toHaveBeenCalledOnce();
  });

  it("makes no availability request when fetchVideoInfo succeeds", async () => {
    const fetchSpy = vi.fn();
    const captureException = vi.fn();

    const result = await runHydration({
      videoId: "8ktONdU_wXU",
      youtube: new YoutubeService({ fetch: fetchSpy as never }),
      captureException,
      metadataEffect: Effect.succeed({
        title: "Brad Makes Mustard | It's Alive | Bon Appétit",
      }),
    });

    expect(result.entityData).toMatchObject({
      title: "Brad Makes Mustard | It's Alive | Bon Appétit",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });
});
