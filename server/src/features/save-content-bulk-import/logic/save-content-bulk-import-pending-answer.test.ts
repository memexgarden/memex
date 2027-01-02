import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { setUpOldRequests } from "../../core/tests/test-old-requests";
import {
  SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
  SAVE_CONTENT_BULK_IMPORT_SOURCE,
} from "../../page-interactions/types";
import { SaveContentBulkImportWorkerService } from "../services/save-content-bulk-import-worker-service";
import { SaveContentBulkImportStorage } from "../storage/save-content-bulk-import-storage";
import { SaveContentBulkImportWorkerLogic } from "./save-content-bulk-import-worker-logic";

it.each([true, {}, { requestId: "page", currentStage: "fetch" }])(
  "refuses an answer with an incomplete pending request: %o",
  async (pending) => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const { addRequest, deps, read } = await setUpOldRequests(backend);
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.end(
        JSON.stringify({ ok: true, started: false, failed: false, pending }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const parentRequestId = await addRequest({
      source: SAVE_CONTENT_BULK_IMPORT_SOURCE,
      result_payload: { totalItems: 1 },
    });
    const itemId = await addRequest({
      source: SAVE_CONTENT_BULK_IMPORT_ITEM_SOURCE,
      parent_request_id: parentRequestId,
      overall_status: "queued",
      fetch_status: "pending",
    });
    const logic = new SaveContentBulkImportWorkerLogic({
      concurrency: 1,
      functionDeps: deps,
      storage: new SaveContentBulkImportStorage({ db: deps.db }),
      service: new SaveContentBulkImportWorkerService({
        functionUrl: `http://127.0.0.1:${port}/`,
        serviceRoleKey: "service-role-key",
        workerServiceToken: "worker-token",
        fetch,
      }),
    });

    await Effect.runPromise(
      logic.processImport({ parentRequestId, recovery: false }),
    );

    expect(requests).toBe(1);
    expect(await read(itemId)).toMatchObject({
      overall_status: "failed",
      last_error_message: "The save service sent an invalid response",
    });
  },
  20_000,
);
