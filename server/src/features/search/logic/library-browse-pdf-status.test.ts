import { Effect } from "effect";
import { Pool } from "pg";
import { expect, it, onTestFinished } from "vitest";
import { OPENROUTER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/self-hosting/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { bindSearchWorkflow } from "../../core/live/bind-search-workflow";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { SearchStorage } from "../storage/search-storage";
import { createDirectSearchQueries } from "../utils/pg-direct";
import { StreamSearchLogic } from "./stream-search-logic";

async function readEvents(response: Response) {
  const text = await response.text();
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

it("preserves failed PDF lifecycle_status and missing-key code on library browse after refresh", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  const pdfId = crypto.randomUUID();
  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, external_id, metadata, lifecycle_status)
     values ($1, 'pdf', $2, $3, $4::jsonb, 'failed')`,
    [
      pdfId,
      user.id,
      `pdf:${pdfId}`,
      JSON.stringify({
        title: "Missing Key Paper",
        ingestion_error: "OpenRouter API key is required",
        ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
      }),
    ],
  );
  await backend.db.query(
    `insert into public.user_content_entities (user_id, content_id)
     values ($1, $2) on conflict do nothing`,
    [user.id, pdfId],
  );

  const pool = new Pool({
    connectionString: backend.stack.databaseUrl,
    max: 2,
  });
  onTestFinished(() => pool.end());
  const captured: unknown[] = [];
  const services = {
    ...createTestBackendServices({ db: backend.serviceClient }),
    backendSentry: {
      captureException: (error: unknown) => captured.push(error),
    },
  } as unknown as FunctionHandlerDeps["services"];
  const storage = {
    search: new SearchStorage({
      db: backend.serviceClient,
      directQueries: createDirectSearchQueries(
        (error) => captured.push(error),
        () => Effect.succeed(pool),
      ),
    }),
  } as unknown as FunctionHandlerDeps["storage"];

  const deps = {
    userId: user.id,
    authClaims: { sub: user.id, role: "authenticated" },
    request: new Request(backend.stack.baseUrl),
    getApiUrl: () => backend.stack.baseUrl,
    services,
    storage,
    searchRuntimeWorkflow: { resolveLandingDemoOwnerUserId: () => null },
    searchWorkflow: bindSearchWorkflow({
      services,
      storage,
      searchWorkflow: {
        functionRegion: null,
        searchSessionStore: { startInvalidation: () => undefined },
      } as unknown as FunctionHandlerDeps["searchWorkflow"],
    }),
  } as unknown as FunctionHandlerDeps;

  const response = await runBoundaryEffect(
    new StreamSearchLogic(deps).execute(
      { query: "", limit: 10, streamLibraryBrowse: true },
      deps,
    ),
  );
  const events = await readEvents(response);
  expect(events[0]).toMatchObject({
    type: "results",
    results: [
      expect.objectContaining({
        id: pdfId,
        type: "pdf",
        status: "failed",
        ingestion_error: "OpenRouter API key is required",
        ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
      }),
    ],
  });
  expect(captured).toEqual([]);
});
