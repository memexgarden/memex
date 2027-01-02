import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { RuntimeLogger } from "../../core/types";
import {
  createRuntimeScope,
  runRuntimeEffect,
} from "../../core/utils/runtime-scope";
import { createStoredRequest } from "../../provider-execution/utils/test-stored-execution";
import { DurableEventPublisher } from "./append-only-event-publisher";
import { openIsolatedDatabase } from "./test-isolated-database";

// Each test uses a real database, which is slow on a loaded machine.
vi.setConfig({ testTimeout: 20_000 });

let database: Awaited<ReturnType<typeof openIsolatedDatabase>>;

beforeAll(async () => {
  database = await openIsolatedDatabase();
}, 60_000);
afterAll(() => database?.close());

/** A publisher whose first save loses its answer, before or after the write. */
async function setup(lost: "before" | "after") {
  let isFirst = true;
  const stored = await createStoredRequest(database, {
    send: async (request) => {
      if (!isFirst || !request.url.includes("append_ai_runtime_event"))
        return database.answer(request);
      isFirst = false;
      if (lost === "after") await database.answer(request);
      throw new TypeError("fetch failed");
    },
  });
  const { storage, userId, request } = stored;
  const connection = await runRuntimeEffect(
    storage.getConnection(userId, request.connectionId),
  );
  const session = await runRuntimeEffect(
    storage.createSession({ userId, connection, request }),
  );
  const execution = await runRuntimeEffect(
    storage.createExecution({ request, connection, session }),
  );
  const logger: RuntimeLogger = { info: vi.fn(), error: vi.fn() };
  return {
    ...stored,
    execution,
    logger,
    publisher: new DurableEventPublisher(storage, createRuntimeScope(), logger),
  };
}

it("continues when the database saved an event but its answer was lost", async () => {
  const { publisher, execution, logger, storedEvents } = await setup("after");

  publisher.appendLive({
    execution,
    payload: { type: "status", status: "running" },
  });
  publisher.appendLive({
    execution,
    payload: { type: "activity", title: "Thinking" },
  });

  expect(await publisher.flush(execution.id)).toBe(2);
  expect((await storedEvents()).map(({ type }) => type)).toEqual([
    "status",
    "activity",
  ]);
  expect(logger.error).not.toHaveBeenCalled();
});

it("fails when the database does not have the event", async () => {
  const { publisher, execution, logger, storedEvents } = await setup("before");

  publisher.appendLive({
    execution,
    payload: { type: "status", status: "running" },
  });

  await expect(publisher.flush(execution.id)).rejects.toThrow("fetch failed");
  expect(await storedEvents()).toEqual([]);
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    "Provider event persistence failed",
    { executionId: execution.id, error: "TypeError: fetch failed" },
  );
});
