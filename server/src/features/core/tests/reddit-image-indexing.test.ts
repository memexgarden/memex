import { waitForContentProcessingStage } from "../../content-processing/utils/wait-for-content-processing-stage";
import type { FunctionHandlerDeps } from "../handlers/types";
import { setupDatabaseDeps } from "../live/setup-deps";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { loadRedditFixture } from "../../reddit/testing/fixtures";
import { mapReddit3PostToEntity } from "../../reddit/utils/reddit-post-mapping";
import { BACKGROUND_WORKER_USER_ID_HEADER } from "../utils/background-worker-service-auth";
import { createTestBackend } from "./api";
import { startTestFunctionRuntime } from "./test-function-runtime";
import { createTestBackendServices } from "./test-services";

it.each([false, true])(
  "stores searchable Reddit text and retains the preview failure (strict media wait: %s)",
  async (strict) => {
    const backend = await createTestBackend();
    pointBackendCodeAtNamespace(backend);
    onTestFinished(() => backend.close());
    const user = await backend.createUser();
    const runtime = await startTestFunctionRuntime(backend.stack, {
      logger: new MemoryLoggerService(),
      images: {
        ...createTestBackendServices().images,
        fetchRemoteImageForAnalysis: () =>
          Effect.fail(
            new Error("Failed to fetch remote asset for analysis (status 403)"),
          ),
      },
    });
    onTestFinished(() => runtime.close());
    const { id: _sourceId, ...reddit } = mapReddit3PostToEntity(
      loadRedditFixture().rawBody,
    );
    const external_id =
      "reddit:" + reddit.subreddit_name + ":" + crypto.randomUUID();
    const response = await fetch(
      runtime.functionsUrl + "/save-content-entity",
      {
        method: "POST",
        headers: {
          ...runtime.workerHeaders,
          [BACKGROUND_WORKER_USER_ID_HEADER]: user.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          data: { ...reddit, external_id },
          waitForEnrichment: true,
          waitForIndexing: true,
          waitForRequiredMediaEnrichment: strict,
        }),
      },
    );
    const body = await response.text();
    if (strict) {
      expect(response.ok, body).toBe(false);
      expect(body).toContain("Required media enrichment is incomplete");
      expect(body).not.toContain("Failed to fetch remote asset for analysis");
    } else {
      expect(response.status, body).toBe(200);
    }
    await runtime.waitForBackgroundTasks();
    const { rows } = await backend.db.query(
      `select r.id, r.last_error_message, r.fetch_status, r.enrichment_status, r.enrichment_error, r.indexing_status, public.chunk_text(c) as text
     from public.content_processing_requests r
     join public.content_entities e on e.id = r.content_entity_id
     left join public.content_search_chunks c on c.content_entity_id = e.id
     where r.user_id = $1 and e.external_id = $2`,
      [user.id, external_id],
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        fetch_status: "completed",
        enrichment_status: "failed",
        enrichment_error: expect.stringContaining("403"),
        indexing_status: "completed",
        text: expect.stringContaining(reddit.title ?? ""),
      }),
    );
    const deps = {
      ...setupDatabaseDeps({ services: createTestBackendServices() }),
      userId: user.id,
    } as FunctionHandlerDeps;
    await expect(
      waitForContentProcessingStage({
        deps,
        requestId: rows[0].id,
        stage: "enrichment",
        expectedImageFailure: "A different image failed",
      }),
    ).rejects.toThrow(
      rows[0].last_error_message ??
        "Content processing enrichment stage failed",
    );
  },
);
