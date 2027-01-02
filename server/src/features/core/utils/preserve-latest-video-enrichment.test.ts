import { expect, it } from "vitest";
import type { VideoMediaEntry } from "@app/common/features/page-interactions/types";
import { preserveLatestVideoEnrichment } from "./preserve-latest-video-enrichment";

const video = (entry: Partial<VideoMediaEntry>): VideoMediaEntry => ({
  type: "video",
  ...entry,
});
const first = video({
  asset_id: "first",
  original_url: "https://v.redd.it/one/DASH_720.mp4",
  transcript_status: "empty",
});
const second = video({
  original_url: "https://v.redd.it/two/DASH_720.mp4",
  audio_url: "https://v.redd.it/two/audio.mp4",
  transcript_status: "failed",
});

it("keeps the enrichment of each video when their order changes", () => {
  const media = preserveLatestVideoEnrichment({
    latestMedia: [first, second],
    nextMedia: [
      // The stored row can lack the ID that the enrichment has since added.
      video({ asset_id: "second", original_url: second.original_url }),
      video({ asset_id: "first", original_url: "https://moved.example/1" }),
    ],
  });

  expect(media.map((entry) => entry.transcript_status)).toEqual([
    "failed",
    "empty",
  ]);
  expect(media[0].audio_url).toBe(second.audio_url);
});

it("copies nothing to a video that it cannot identify", () => {
  const nextMedia = [
    video({ original_url: "https://v.redd.it/new/DASH_720.mp4" }),
    video({ duration: 3 }),
  ];

  expect(
    preserveLatestVideoEnrichment({
      latestMedia: [first, video({ transcript_status: "failed" })],
      nextMedia,
    }),
  ).toEqual(nextMedia);
});
