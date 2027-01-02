// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import video from "@/features/testing/fixtures/content-types/youtube-video-steve-jobs-boCM-3W6-Sk.json";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import {
  embedNoteVideo,
  inlineNoteTimestamps,
} from "../utils/t3-composer-content";
import { NoteTimeRange } from "./note-time-range";

it("keeps a saved range with the following text and preserves its endpoints", () => {
  const attrs = {
    referenceType: "youtube-range-selector",
    startTime: 736,
    endTime: 938,
  };
  const text = { type: "text", text: "A note" };
  const doc = inlineNoteTimestamps({
    type: "doc",
    content: [
      { type: "memex-block-reference", attrs },
      { type: "paragraph", content: [text] },
    ],
  });
  expect(doc.content).toEqual([
    {
      type: "paragraph",
      content: [
        {
          type: "memex-inline-reference",
          attrs: { ...attrs, renderType: "small" },
        },
        { type: "text", text: " " },
        text,
      ],
    },
  ]);
  expect(inlineNoteTimestamps(doc)).toEqual(doc);
});

it("seeks independently from each end of a note range", () => {
  const seek = vi.fn();
  renderInApp(
    <NoteTimeRange
      id="range"
      start={736}
      end={938}
      state="resolved"
      tooltip="12:16–15:38"
      onSeek={seek}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Jump to start time 12:16" }),
  );
  fireEvent.keyDown(
    screen.getByRole("button", { name: "Jump to end time 15:38" }),
    { key: "Enter" },
  );
  expect(seek.mock.calls.map(([, time]) => time)).toEqual([736, 938]);
});

it("identifies a range from another video beside its times", () => {
  const title = video.videoInfo.title;
  const { getByText } = renderInApp(
    <NoteTimeRange
      id={video.videoId}
      videoTitle={title}
      start={12}
      end={20}
      state="resolved"
      tooltip={title}
      onSeek={vi.fn()}
    />,
  );
  expect(getByText(`00:20 ${title}`)).toBeTruthy();
});

it.each(["video_transcript", "transcript-segment", "youtube-segment"])(
  "keeps a later range inline when a %s block owns the player",
  (referenceType) => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "memex-block-reference",
          attrs: { referenceType, youtubeId: video.videoId, startTime: 12 },
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: video.videoInfo.title },
            {
              type: "memex-inline-reference",
              attrs: {
                referenceType: "youtube-range-selector",
                youtubeId: video.videoId,
                startTime: 20,
                endTime: 40,
              },
            },
          ],
        },
      ],
    };
    expect(embedNoteVideo(doc)).toEqual(doc);
  },
);
