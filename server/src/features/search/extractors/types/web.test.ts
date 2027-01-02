import {
  UNAVAILABLE_YOUTUBE_VIDEO_TITLE,
  YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
} from "@app/common/features/youtube/types";
import { expect, it } from "vitest";
import { runBoundaryEffect } from "../../../core/utils/boundary-effect";
import { buildChunks } from "../../indexing/shared/test-canonical-chunks";
import { extractWebChunks, extractWebFtsText } from "./web";

const TEXT = "Mix flour and water. Wait one day.";

it.each(["", "  \n", "<html><body><div></div></body></html>"])(
  "finds a page whose HTML has no text as a whole, without passages: %j",
  async (html) => {
    const row = { title: "Starter guide", html, full_text: TEXT };
    expect(await runBoundaryEffect(extractWebChunks(row))).toEqual([]);
    expect(await extractWebFtsText(row)).toContain(TEXT);
  },
);

it("finds a page that could not be fetched by its description and address", async () => {
  const page = {
    title: "Starter guide",
    url: "https://example.com/starter",
    description: TEXT,
    public_web_detection_evidence: [
      { type: "public-fetch-failed", reason: "Not found" },
    ],
  };
  const passagesOf = async (row: object) =>
    (await runBoundaryEffect(extractWebChunks({ ...row }))).map(
      ({ anchorText }) => anchorText,
    );

  expect(await passagesOf(page)).toEqual([TEXT, page.url]);
  expect(await passagesOf({ ...page, title: page.url })).toEqual([TEXT]);
  expect(await passagesOf({ ...page, full_text: "Feed it." })).toEqual([
    TEXT,
    "Feed it.",
  ]);
});

it("finds a video that is gone by what is known of it, not by the notice", async () => {
  const notice = "This video is private on YouTube.";
  const video = {
    title: UNAVAILABLE_YOUTUBE_VIDEO_TITLE,
    url: "https://www.youtube.com/watch?v=6PG6WEF716o",
    description: notice,
    public_web_detection_evidence: [
      {
        type: "public-fetch-failed",
        reason: notice,
        reasonCode: YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
      },
    ],
  };
  const textsOf = async (row: object) =>
    (await runBoundaryEffect(extractWebChunks({ ...row }))).map(
      ({ text }) => text,
    );

  expect(await textsOf(video)).toEqual([video.url]);
  expect((await buildChunks("web", video)).map(({ text }) => text)).toEqual([
    video.url,
  ]);
  expect(await extractWebFtsText(video)).toBe("");
  const known = {
    ...video,
    title: "Starter guide",
    description: `${notice}\n\n${TEXT}`,
  };
  expect((await textsOf(known)).join()).not.toContain(notice);
  expect(await extractWebFtsText(known)).toBe(`Starter guide\n${TEXT}`);
});

it("uses only the HTML of a page that has both", async () => {
  const chunks = await runBoundaryEffect(
    extractWebChunks({
      title: "Starter guide",
      html: "<html><body><p>Feed the starter each morning.</p></body></html>",
      full_text: TEXT,
    }),
  );
  expect(chunks.map(({ anchorText }) => anchorText)).toEqual([
    "Feed the starter each morning.",
  ]);
});
