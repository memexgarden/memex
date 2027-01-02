import { expect, it, vi } from "vitest";
import { SAVE_INSUFFICIENT_CREDITS_ERROR_CODE } from "@app/common/features/entitlements/types";
import { makePageInteractionsRpc as make } from "./test-page-interactions-rpc";

const PAGE = { data: { url: "https://example.com" } };
const offline = expect.objectContaining({ message: "offline" });

it("reports a retry state that was not stored and still fails the save", async () => {
  const { logic, outbox, callFunction, captureError } = make();
  callFunction.mockImplementation(async () => {
    // The save is queued before it is sent. Then a newer app version takes
    // over the database.
    await outbox.clearDatabase();
    await outbox.upgradeDatabase();
    throw new Error("offline");
  });

  await expect(logic.saveContentEntity(PAGE)).rejects.toEqual(offline);

  expect(captureError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("less than the existing version"),
    }),
    { context: "page-interactions:save-outbox-update", errorClass: "yellow" },
  );
  await logic.cleanup();
});

it("does not send a refused save later when its row cannot be deleted", async () => {
  const { logic, outbox, callFunction, captureError } = make();
  callFunction.mockRejectedValue(
    Object.assign(new Error("No credits"), {
      processingRequestId: crypto.randomUUID(),
      errorCode: SAVE_INSUFFICIENT_CREDITS_ERROR_CODE,
    }),
  );
  await outbox.rows();
  await outbox.refuseDeletes();

  await expect(logic.saveContentEntity(PAGE)).rejects.toThrow("No credits");

  expect(captureError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("storage is closed"),
    }),
    { context: "page-interactions:clear-save-outbox", errorClass: "yellow" },
  );
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60 * 1000);
  await logic.replayQueuedSaveRequests();
  expect(callFunction).toHaveBeenCalledTimes(1);
  await logic.cleanup();
});

it("does not send a replayed save again when its row cannot be deleted", async () => {
  const { logic, outbox, callFunction, captureError } = make();
  await expect(logic.saveContentEntity(PAGE)).rejects.toEqual(offline);
  await outbox.refuseDeletes();
  callFunction.mockResolvedValue({ ok: true, processingRequestId: "stored" });

  await logic.replayQueuedSaveRequests();
  expect(callFunction).toHaveBeenCalledTimes(2);
  expect(captureError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("storage is closed"),
    }),
    { context: "page-interactions:clear-save-outbox", errorClass: "yellow" },
  );

  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60 * 1000);
  await logic.replayQueuedSaveRequests();
  expect(callFunction).toHaveBeenCalledTimes(2);
  await logic.cleanup();
});
