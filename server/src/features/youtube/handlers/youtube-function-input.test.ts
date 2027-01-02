import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { savedContent } from "../../content-enrichment/logic/test-saved-content";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { loadYoutubeTweetReferenceFixture } from "../testing/fixtures";
import {
  assertEnrichYoutubeInput,
  assertFetchTranscriptInput,
} from "../utils/youtube-function-input";
import { enrichYoutubeContent } from "./enrich-youtube-content";
import { fetchYoutubeTranscript } from "./fetch-transcript";

describe("fetch-youtube-transcript", () => {
  it.each([
    [{ language: "en" }, "videoId must be a string"],
    [{ videoId: " ", language: "en" }, "videoId is required"],
    [{ videoId: "DIa0MYJzM5I" }, "language must be a string"],
    [{ videoId: "DIa0MYJzM5I", language: "" }, "language is required"],
    [
      { videoId: "DIa0MYJzM5I", language: "en", source: "video" },
      "source must be captions or audio",
    ],
  ])("refuses %j as wrong input", (payload, message) => {
    expect(() => assertFetchTranscriptInput(payload)).toThrow(
      expect.objectContaining({ httpStatus: 400, message }),
    );
  });

  it("saves the video and gives its transcript for each known source", async () => {
    const { transcriptSegments, videoInfo } =
      loadYoutubeTweetReferenceFixture();
    const videoId = randomUUID().slice(0, 11);
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    pointBackendCodeAtNamespace(backend);
    const { id: userId } = await backend.createUser();
    onTestFinished(async () => {
      await backend.db.query(
        "delete from public.content_entities where external_id = $1",
        [videoId],
      );
    });
    const deps = {
      ...setupDatabaseDeps({
        services: createTestBackendServices({
          overrides: {
            youtubeTranscripts: {
              fetchVideoInfo: async () => ({ ...videoInfo, id: videoId }),
              fetchTranscript: async () => transcriptSegments,
            },
          },
        }),
      }),
      userId,
      request: new Request("https://memex.test/fetch-youtube-transcript"),
      // The enrichment after the save is not part of this test.
      invokeRegisteredFunction: async () => ({ success: true, entity: {} }),
      backgroundTaskTracker: { track: () => undefined },
    } as unknown as FunctionHandlerDeps;
    const call = (source: unknown) =>
      fetchYoutubeTranscript(
        { videoId, language: "en", source } as never,
        deps,
      );
    const readLibrary = async () => {
      const { rows } = await backend.db.query(
        `select content.metadata->>'title' as title
           from public.user_content_entities entry
           join public.content_entities content on content.id = entry.content_id
          where entry.user_id = $1 and content.external_id = $2`,
        [userId, videoId],
      );
      return rows;
    };

    await expect(call("video")).rejects.toMatchObject({ httpStatus: 400 });
    expect(await readLibrary()).toEqual([]);

    // The audio comes last: it needs a saved video, and this one has captions.
    for (const source of [undefined, null, "captions", "audio"]) {
      const { transcript } = await call(source);
      expect(transcript.map(({ text }) => text)).toEqual(
        transcriptSegments.map(({ text }) => text),
      );
    }
    expect(await readLibrary()).toEqual([{ title: videoInfo.title }]);
  }, 60_000);
});

describe("youtube-enrich-content", () => {
  it.each([
    [{ entity_id: 7 }, "entity_id must be a string"],
    [
      { entity_id: "row", waitForEnrichment: "false" },
      "waitForEnrichment must be true or false",
    ],
    [{ entity_id: "row", skipBilling: 1 }, "skipBilling must be true or false"],
  ])("refuses %j as wrong input", (payload, message) => {
    expect(() => assertEnrichYoutubeInput(payload)).toThrow(
      expect.objectContaining({ httpStatus: 400, message }),
    );
  });

  it("treats null as an absent field", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const video = await createEnrichment({
      backend,
      saved: await savedContent.youtube(),
      faults: {},
    });
    const call = (fields: object) =>
      enrichYoutubeContent(
        { entity_id: video.id, ...fields } as never,
        video.deps,
      );
    const before = await video.readRow();

    await expect(call({ skipBilling: 1 })).rejects.toMatchObject({
      httpStatus: 400,
    });
    expect(await video.readRow()).toEqual(before);

    await call({ reason: null, skipBilling: null, waitForEnrichment: null });
    expect(await video.storedResults()).toEqual({
      descriptions: 1,
      transcripts: 1,
      summaries: 1,
    });
  }, 60_000);
});
