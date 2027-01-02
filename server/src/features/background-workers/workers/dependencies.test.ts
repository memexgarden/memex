import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { createWorkerFunctionDeps } from "./dependencies";

// A quoted post is saved without a charge, and the workers enrich it.
test("the enrichment in the workers keeps the exemption from the charge", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const deps = createWorkerFunctionDeps({
    db: backend.serviceClient,
    requestUrl: "http://localhost/content-processing",
    services: createTestBackendServices(),
  });
  const payloads: unknown[] = [];
  deps.contentEnrichmentRequestWorkflow = {
    createLogic: async () => ({
      enrichContent: (payload: unknown) => {
        payloads.push(payload);
        return Effect.succeed({ success: true });
      },
    }),
  } as unknown as FunctionHandlerDeps["contentEnrichmentRequestWorkflow"];

  await deps.invokeRegisteredFunction!("enrich-content", {
    entity_id: "post",
    skipBilling: true,
  } as never);

  expect(payloads).toEqual([expect.objectContaining({ skipBilling: true })]);
});
