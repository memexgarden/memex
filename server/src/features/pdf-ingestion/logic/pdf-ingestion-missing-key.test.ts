import { describe, expect, it } from "vitest";
import {
  OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
  ProviderNotConfiguredError,
} from "@app/common/features/self-hosting/types";
import { createStopPoint } from "../../core/tests/stop-point";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { PdfNativeDocumentService } from "../services/pdf-native-document-service";
import { TestPdfIngestionStorage } from "../storage/test-pdf-ingestion-storage";
import {
  createLogRecorder,
  createTestPdfIngestionDeps,
  paperBytes,
  promptOf,
  recordedChat,
  runnerConfig,
} from "../utils/test-pdf-ingestion-deps";
import { PdfIngestionLogic } from "./pdf-ingestion-logic";

async function setupInitializedPaper(pageClaimBatchSize = 1) {
  const logger = createLogRecorder();
  const test = createTestPdfIngestionDeps({
    storage: new TestPdfIngestionStorage(),
    logger,
    nativeDocuments: new PdfNativeDocumentService({ logger }),
  });
  const logic = new PdfIngestionLogic(test.deps);
  test.storage.objects.set("pdf-assets/pending/paper.pdf", paperBytes);
  const { contentEntityId, jobId } = await runBoundaryEffect(
    logic.initializePdfSource({
      payload: {
        userId: "user-1",
        sourceStorage: { storagePath: "pending/paper.pdf" },
        processingRequestId: "request-1",
      },
      startIngestion: () => {},
    }),
  );
  const runner = logic.createRunner({
    ...runnerConfig,
    pageClaimBatchSize,
  });
  return { ...test, logic, runner, contentEntityId, jobId: jobId! };
}

describe("PDF ingestion without an OpenRouter key", () => {
  it("checks only the first unread page for credits before rendering anything", async () => {
    const test = await setupInitializedPaper(runnerConfig.pageClaimBatchSize);
    const opened = test.documents.opened;
    test.deps.services.openRouter.supportsChat = async () => false;
    const result = await runBoundaryEffect(
      test.runner.run({ jobId: test.jobId, recovery: false }),
    );
    expect(result.status).toBe("failed");
    expect(test.chatRequests).toHaveLength(0);
    expect(test.documents.opened).toBe(opened);
    expect(test.storage.pageJobs.length).toBeGreaterThan(1);
    expect(test.storage.pageJobs[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      next_retry_at: null,
      last_error: "OpenRouter API key is required",
      finished_at: expect.any(String),
    });
    expect(
      test.storage.pageJobs
        .slice(1)
        .every((page) => page.status === "pending" && page.attempts === 0),
    ).toBe(true);
    expect(
      test.storage.entities.get(test.contentEntityId)?.metadata,
    ).toMatchObject({
      ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
    });
    await expect(
      runBoundaryEffect(test.runner.listUnfinishedJobIds()),
    ).resolves.toEqual([]);
  });

  it("keeps earlier pages and reads the rest if credits arrive before the first claim", async () => {
    const test = await setupInitializedPaper();
    const stop = createStopPoint();
    const respond = test.chat.respond;
    test.chat.respond = async (request) => {
      await stop.reach(promptOf(request));
      return respond(request);
    };
    await stop.runUntil(
      test.runner.run({ jobId: test.jobId, recovery: false }),
      (prompt) => prompt.includes("Page number: 2."),
    );
    test.chat.respond = respond;
    const first = test.storage.page(test.contentEntityId, 1);
    expect(first).toBe(recordedChat("page", 1).content);
    test.deps.services.openRouter.supportsChat = async () =>
      test.storage.pageJobs.some((page) => page.status === "running");
    const result = await runBoundaryEffect(
      test.logic
        .createRunner(runnerConfig)
        .run({ jobId: test.jobId, recovery: true }),
    );
    expect(result.status).toBe("completed");
    expect(
      test.chatRequests.filter((request) =>
        promptOf(request).includes("Page number: 1."),
      ),
    ).toHaveLength(1);
    expect(test.storage.page(test.contentEntityId, 1)).toBe(first);
    expect(
      test.storage.pageJobs.every(
        (row) => row.status === "completed" && row.attempts === 0,
      ),
    ).toBe(true);
  });

  it("saves the PDF, stops on the first attempt with the missing-key code, and does not retry", async () => {
    const test = await setupInitializedPaper();
    test.storage.requests.push({
      id: "request-1",
      user_id: "user-1",
      overall_status: "running",
      auto_tagging_status: "pending",
    });
    test.chat.respond = async () => {
      throw new ProviderNotConfiguredError("openrouter");
    };

    const result = await runBoundaryEffect(
      test.runner.run({ jobId: test.jobId, recovery: false }),
    );

    expect(result).toEqual({
      jobId: test.jobId,
      status: "failed",
      message: "OpenRouter API key is required",
    });
    expect(test.chatRequests).toHaveLength(1);
    expect(test.storage.pageJobs[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      next_retry_at: null,
      finished_at: expect.any(String),
    });
    expect(
      test.storage.pageJobs
        .slice(1)
        .every((row) => row.status === "pending" && row.attempts === 0),
    ).toBe(true);
    expect(test.storage.jobs.get(test.jobId)).toMatchObject({
      status: "failed",
      error_message: "OpenRouter API key is required",
    });
    expect(test.storage.entities.get(test.contentEntityId)).toMatchObject({
      lifecycle_status: "failed",
      metadata: {
        ingestion_error: "OpenRouter API key is required",
        ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
      },
    });
    await expect(
      runBoundaryEffect(test.runner.listUnfinishedJobIds()),
    ).resolves.toEqual([]);
    expect(test.capturedErrors).toEqual([]);
  });

  it("clears the missing-key error code once a key is available and indexing completes", async () => {
    const test = await setupInitializedPaper();
    const originalRespond = test.chat.respond;
    test.chat.respond = async () => {
      throw new ProviderNotConfiguredError("openrouter");
    };

    await runBoundaryEffect(
      test.runner.run({ jobId: test.jobId, recovery: false }),
    );
    expect(
      test.storage.entities.get(test.contentEntityId)?.metadata,
    ).toMatchObject({
      ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
    });

    // Simulate backfill re-queuing the failed page and job once an OpenRouter key exists.
    test.chat.respond = originalRespond;
    const job = test.storage.jobs.get(test.jobId)!;
    job.status = "running";
    job.error_message = null;
    job.finished_at = null;
    Object.assign(test.storage.pageJobs[0], {
      status: "pending",
      attempts: 0,
      last_error: null,
      next_retry_at: null,
      finished_at: null,
    });

    const fullRunner = test.logic.createRunner(runnerConfig);
    const resumed = await runBoundaryEffect(
      fullRunner.run({ jobId: test.jobId, recovery: false }),
    );

    expect(resumed).toEqual({ jobId: test.jobId, status: "completed" });
    expect(test.storage.entities.get(test.contentEntityId)).toMatchObject({
      lifecycle_status: "indexing-done",
      metadata: {
        ingestion_error: null,
        ingestion_error_code: null,
      },
    });
  });
});
