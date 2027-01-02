import { expect, it } from "vitest";
import { STALE_ANNOTATION_CONFLICT_ERROR_CODE } from "@app/common/features/annotations/types";
import { YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE } from "@app/common/features/youtube/types";
import {
  isNonRetryableSaveErrorCode,
  isStoredForGood,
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

it("stops retrying a stale annotation conflict without deleting its local copy", () => {
  const conflict = {
    ok: false,
    error: "This note was updated on another device.",
    errorCode: STALE_ANNOTATION_CONFLICT_ERROR_CODE,
    processingRequestId: "stored",
  };
  expect(isNonRetryableSaveErrorCode(conflict.errorCode)).toBe(true);
  expect(isStoredForGood(conflict)).toBe(false);

  const item = {
    data: { id: "note-1", type: "annotation" as const, text: "Local edit" },
    isUpdate: true,
    expectedUpdatedAt: "2027-01-01T00:00:00.000000Z",
  };
  const failure = readSaveReply({ items: [item] }, { results: [conflict] }, []);
  expect(failure).toMatchObject({
    remainingBatch: { items: [item] },
    stopRetrying: true,
    skipErrorReporting: true,
  });
});
