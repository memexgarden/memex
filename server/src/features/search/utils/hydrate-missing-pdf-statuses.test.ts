import { expect, it, onTestFinished } from "vitest";
import {
  missingPdfStatusIds,
  mergePdfStatuses,
} from "@app/common/features/core/utils/search/pdf-lifecycle-status";
import { OPENROUTER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/self-hosting/types";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";

it("hydrates only PDF results that need a status and respects the projection", async () => {
  const database = await openIsolatedDatabase();
  onTestFinished(() => database.close());
  const pdfId = crypto.randomUUID();
  const userId = await database.createUser();
  const rows = await database.query<{ id: string; lifecycle_status: string }>(
    `insert into public.content_entities (id, type, user_id, external_id, metadata, lifecycle_status)
     values ($1,'pdf',$2,$3,$4::jsonb,'failed') returning id, lifecycle_status`,
    [
      pdfId,
      userId,
      `pdf:${pdfId}`,
      JSON.stringify({
        ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
      }),
    ],
  );
  const missing = {
    id: pdfId,
    type: "pdf" as const,
    title: "Report",
    url: "https://example.org/report.pdf",
    created_at: 1,
    updated_at: 1,
    ingestion_error_code: OPENROUTER_NOT_CONFIGURED_ERROR_CODE,
  };
  const web = {
    id: crypto.randomUUID(),
    type: "web" as const,
    title: "Example",
    url: "https://example.org/",
    normalized_url: "example.org",
    created_at: 1,
    updated_at: 1,
  };
  const current = { ...missing, status: "indexing-done" };
  const results = [missing, web, current, missing];
  expect(missingPdfStatusIds(results)).toEqual([pdfId]);
  expect(missingPdfStatusIds([current, web])).toEqual([]);
  expect(missingPdfStatusIds(results, { includeFields: ["title"] })).toEqual(
    [],
  );
  expect(missingPdfStatusIds(results, { excludeFields: ["status"] })).toEqual(
    [],
  );
  const statuses = new Map(rows.map((row) => [row.id, row.lifecycle_status]));
  const hydrated = { ...missing, status: statuses.get(pdfId) };
  expect(mergePdfStatuses(results, statuses)).toEqual([
    hydrated,
    web,
    current,
    hydrated,
  ]);
});
