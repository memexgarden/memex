import { expect, it } from "vitest";
import { makePageInteractionsRpc, STORED } from "./test-page-interactions-rpc";

it("sends a stored save again when it failed for a short time", async () => {
  const { logic, callFunction, outbox } = makePageInteractionsRpc();
  const unavailable = Object.assign(new Error("The site did not answer"), {
    processingRequestId: "stored",
  });
  callFunction.mockRejectedValue(unavailable);
  await expect(
    logic.saveContentEntity({ data: { url: "https://example.com/a" } }),
  ).rejects.toThrow("did not answer");
  await logic.replayQueuedSaveRequests();
  expect(await outbox.rows()).toHaveLength(1);

  callFunction.mockResolvedValue(STORED);
  await logic.replayQueuedSaveRequests();
  expect(callFunction).toHaveBeenCalledTimes(3);
  expect(await outbox.rows()).toEqual([]);
  await logic.cleanup();
});
