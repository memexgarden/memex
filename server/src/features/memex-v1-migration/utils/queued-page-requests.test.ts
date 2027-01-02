import { expect, it } from "vitest";
import { getQueuedPageRequestIds } from "./queued-page-requests";

it("finds a page that was queued with an earlier content ID", () => {
  const requestIds = getQueuedPageRequestIds(
    [
      { id: "request-1", source_id: "channel", content_id: "old-id" },
      { id: "request-2", source_id: "gone", content_id: "other-id" },
      { id: "request-3", source_id: "note", content_id: null },
    ],
    [{ sourceId: "channel", contentId: "new-id" }],
  );

  expect([...requestIds]).toEqual([
    ["new-id", "request-1"],
    ["other-id", "request-2"],
  ]);
});
