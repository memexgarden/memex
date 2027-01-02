/**
 * Bulk imports that cannot be queued, on the isolated backend. The doubles are
 * the connection, which loses single requests, and the services outside.
 */
import { expect, onTestFinished, test } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { describeRequest } from "../../core/tests/stop-point";
import { createTestBackendServices } from "../../core/tests/test-services";
import { TestSaveContentBulkImportRunnerService } from "../services/test-save-content-bulk-import-runner-service";
import { saveContentBatch } from "./save-content-entity-logic";

const IMPORT = "save-content-bulk-import";
// The user finds these in the failed saves.
const FAILED_SAVE = "save-content-entity";
const LOST = "The import request is lost";
const LOST_RECORD = "The failure record is lost";
const isInsert = (request: string) =>
  /^POST \S+\/content_processing_requests\b/.test(request);
const isUpdate = (request: string) =>
  request.includes("/rpc/memex_update_content_processing_request") ||
  /^PATCH \S+\/content_processing_requests\b/.test(request);

async function startImport(
  getLoss: (
    request: string,
    counts: { inserts: number },
  ) => string | false | undefined,
  runner = new TestSaveContentBulkImportRunnerService(),
) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser({ initialize: false });
  const reports: { error: unknown; context?: string }[] = [];
  const services = createTestBackendServices({
    overrides: { saveContentBulkImportRunner: runner },
  });
  const counts = { inserts: 0 };
  const deps = {
    ...setupDatabaseDeps({
      services: {
        ...services,
        backendSentry: {
          ...services.backendSentry,
          captureException: (error: unknown, report?: { context?: string }) => {
            reports.push({ error, context: report?.context });
          },
        } as typeof services.backendSentry,
      },
      fetch: async (input, init) => {
        const request = describeRequest(input, init);
        if (isInsert(request)) counts.inserts += 1;
        const loss = getLoss(request, counts);
        if (loss) throw new TypeError(loss);
        return fetch(input, init);
      },
    }),
    userId: user.id,
  } as FunctionHandlerDeps;

  const [result] = await Promise.allSettled([
    saveContentBatch({
      payload: {
        items: Array.from({ length: 6 }, (_, index) => ({
          data: { url: `https://example.org/${index}` },
        })),
      },
      deps,
    }),
  ]);

  const { rows } = await backend.db.query<{
    source: string;
    status: string;
    fetch: string;
    error: string | null;
  }>(
    `select source, overall_status as status, fetch_status as fetch,
            last_error_message as error
       from public.content_processing_requests where user_id = $1`,
    [user.id],
  );
  return {
    result,
    triggers: runner.triggers,
    reports,
    imports: rows.filter((row) => row.source === IMPORT),
    items: rows.filter((row) => row.source !== IMPORT),
  };
}

const failedWith = (error: string) => ({
  status: "failed",
  fetch: "failed",
  error: expect.stringContaining(error),
});
const failed = failedWith(LOST);
const refused = {
  status: "rejected",
  reason: { message: expect.stringContaining(LOST) },
};

test("an import ends as failed with its queued items when an item cannot be queued", async () => {
  // The first insert is the import.
  const { result, imports, items, triggers } = await startImport(
    (request, { inserts }) => isInsert(request) && inserts === 4 && LOST,
  );

  expect(result).toMatchObject(refused);
  expect(imports).toEqual([{ source: IMPORT, ...failed }]);
  expect(items.length).toBeGreaterThan(0);
  expect(items).toEqual(items.map(() => ({ source: FAILED_SAVE, ...failed })));
  expect(triggers).toEqual([]);
}, 60_000);

test("an import ends as failed with its items when they cannot be counted", async () => {
  const { result, imports, items, triggers } = await startImport(
    (request) => request.includes('"queuedItems":6') && LOST,
  );

  expect(result).toMatchObject(refused);
  expect(imports).toEqual([{ source: IMPORT, ...failed }]);
  expect(items).toEqual(
    Array.from({ length: 6 }, () => ({ source: FAILED_SAVE, ...failed })),
  );
  expect(triggers).toEqual([]);
}, 60_000);

test("an import reports a failure that it cannot store, and fails with the first error", async () => {
  const { result, reports, triggers } = await startImport(
    (request, { inserts }) => {
      if (isInsert(request) && inserts === 4) return LOST;
      return isUpdate(request) && LOST_RECORD;
    },
  );

  expect(result).toMatchObject(refused);
  expect(reports).toContainEqual({
    error: expect.objectContaining({
      message: expect.stringContaining(LOST_RECORD),
    }),
    context: "save-content-bulk-import:record-failure",
  });
  expect(triggers).toEqual([]);
}, 60_000);

test("an import names its request to the workers", async () => {
  const { result, imports, triggers } = await startImport(() => false);

  expect(imports).toMatchObject([{ status: "running" }]);
  expect(triggers).toEqual([{ parentRequestId: expect.any(String) }]);
  expect(result).toMatchObject({
    value: {
      bulkImport: {
        parentProcessingRequestId: triggers[0]!.parentRequestId,
      },
    },
  });
}, 60_000);

test("an import shows its links as failed when the workers cannot be reached", async () => {
  const { result, imports, items, reports } = await startImport(
    () => false,
    new TestSaveContentBulkImportRunnerService({
      error: new Error("Workers are away"),
    }),
  );

  // The client reads the failure of each link from its request.
  expect(result).toMatchObject({
    status: "fulfilled",
    value: { bulkImport: { processingRequestIds: { length: 6 } } },
  });
  const unreachable = failedWith("Workers are away");
  expect(imports).toEqual([{ source: IMPORT, ...unreachable }]);
  expect(items).toEqual(
    Array.from({ length: 6 }, () => ({ source: FAILED_SAVE, ...unreachable })),
  );
  expect(reports).toEqual([
    {
      error: expect.objectContaining({ message: "Workers are away" }),
      context: "save-content-bulk-import:trigger",
    },
  ]);
}, 60_000);
