import { expect, it } from "vitest";
import { YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE } from "@app/common/features/youtube/types";
import {
  isNonRetryableSaveErrorCode,
  readSaveReply,
} from "./save-outbox-reply";

it("does not send a save again when its YouTube video is gone", () => {
  expect(
    isNonRetryableSaveErrorCode(YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE),
  ).toBe(true);
});

it("keeps the copy when the response has no saved item or receipt", () => {
  const item = {
    data: { url: "https://example.com/" },
    responseMode: "receipt" as const,
  };
  expect(readSaveReply(item, { ok: true }, [])?.error).toBeInstanceOf(Error);
  expect(
    readSaveReply(item, { ok: true, processingRequestId: "request" }, []),
  ).toBeUndefined();
  expect(
    readSaveReply(
      { items: [item] },
      { results: [{ ok: true, queued: true }] },
      [],
    )?.error,
  ).toBeInstanceOf(Error);
});

it("sends only the stored items of a batch again that can still succeed", () => {
  const items = ["a", "b"].map((path) => ({
    data: { url: `https://example.com/${path}` },
  }));
  const failed = { ok: false, processingRequestId: "stored" };
  const failure = readSaveReply(
    { items },
    {
      results: [
        { ...failed, error: "The site did not answer" },
        {
          ...failed,
          error: "Gone",
          errorCode: YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
        },
      ],
    },
    [],
  );
  expect(failure).toMatchObject({ remainingBatch: { items: [items[0]] } });
  expect(failure?.stoppedBatch).toBeUndefined();
});
