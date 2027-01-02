import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { Effect } from "effect";
import { expect, it } from "vitest";
import type { FunctionHandlerDeps } from "../handlers/types";
import { triggerRegisteredFunctionBestEffort } from "./internal-function-invocation";

it("reports a PDF embedding call that failed", async () => {
  const failure = new Error("The functions process is away");
  const reports: unknown[][] = [];
  const deps = {
    userId: "user-1",
    services: {
      logger: new MemoryLoggerService(),
      backendSentry: {
        captureException: (...report: unknown[]) => reports.push(report),
      },
      cloudFunctions: { invoke: () => Effect.fail(failure) },
    },
  } as unknown as FunctionHandlerDeps;

  await triggerRegisteredFunctionBestEffort({
    deps,
    functionName: "process-pdf-embeddings",
    payload: { job_id: "job-1" },
    contextLabel: "test",
  });

  expect(reports).toEqual([
    [
      failure,
      {
        context: "async-enrichment:pdf:process-pdf-embeddings-trigger",
        extras: expect.objectContaining({ jobId: "job-1", userId: "user-1" }),
      },
    ],
  ]);
});
