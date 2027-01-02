/**
 * A delete while the search service is down. The database and the rows are
 * real. Only the address of the search service changes.
 */
import { Effect } from "effect";
import { expect, it } from "vitest";
import type { DeleteContentEntityInput } from "@app/common/features/page-interactions/handlers/types";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import {
  addChatWithSummary,
  addNote,
  addPage,
  backend,
  owner,
  reader,
  readStoredIds,
  useDeleteBackend,
} from "../../core/tests/test-page-interactions-backend";
import { createTestBackendServices } from "../../core/tests/test-services";
import { DeleteContentEntityLogic } from "./delete-content-entity-logic";

const CLOSED_PORT = "http://127.0.0.1:1";

useDeleteBackend(createTestBackend);

/** Deletes as the owner, and returns the reports about the search service. */
async function deleteDuringOutage(input: DeleteContentEntityInput) {
  pointBackendCodeAtNamespace(backend);
  process.env.QDRANT_URL = CLOSED_PORT;
  const reports: unknown[] = [];
  const { storage, pageInteractionsRuntimeWorkflow } = setupDatabaseDeps({
    services: createTestBackendServices(),
  });
  const logic = new DeleteContentEntityLogic({
    storage,
    pageInteractionsRuntimeWorkflow,
    captureException: async (_error, options) => {
      reports.push(options);
      return true;
    },
  });
  await Effect.runPromise(logic.execute({ input, userId: owner.id }));
  return reports;
}

const reportOf = (failedCount: number) => ({
  context: "page-interactions:delete-search-index",
  extras: { contentId: expect.any(String), failedCount },
});

async function readLibraryOwners(contentId: string) {
  const { rows } = await backend.db.query<{ user_id: string }>(
    "select user_id from public.user_content_entities where content_id = $1",
    [contentId],
  );
  return rows.map((row) => row.user_id);
}

it.each<{
  name: string;
  add: () => Promise<{ input: DeleteContentEntityInput; deleted: string[] }>;
}>([
  {
    name: "a page with its note",
    add: async () => {
      const pageId = await addPage();
      const note = await addNote({ user: owner, references: [pageId] });
      return { input: { kind: "page", pageId }, deleted: [pageId, note] };
    },
  },
  {
    name: "a note",
    add: async () => {
      const annotationId = await addNote({ user: owner, references: [] });
      return {
        input: { kind: "annotation", annotationId },
        deleted: [annotationId],
      };
    },
  },
  {
    name: "a chat with its summary",
    add: async () => {
      const { thread, summary } = await addChatWithSummary();
      return {
        input: { kind: "chatThread", threadId: thread },
        deleted: [thread, summary],
      };
    },
  },
])(
  "deletes $name and reports the failed search update once",
  async ({ add }) => {
    const { input, deleted } = await add();
    const kept = [
      await addNote({ user: owner, references: [] }),
      await addNote({ user: reader, references: [] }),
    ];

    const reports = await deleteDuringOutage(input);

    expect(await readStoredIds([...deleted, ...kept])).toEqual(kept.sort());
    expect(reports).toEqual([reportOf(deleted.length)]);
  },
  60_000,
);

it("removes the note of another account only from the own library", async () => {
  const annotationId = await addNote({ user: reader, references: [] });
  await backend.db.query(
    "insert into public.user_content_entities (user_id, content_id) values ($1, $2)",
    [owner.id, annotationId],
  );

  const reports = await deleteDuringOutage({
    kind: "annotation",
    annotationId,
  });

  expect(await readStoredIds([annotationId])).toEqual([annotationId]);
  expect(await readLibraryOwners(annotationId)).toEqual([reader.id]);
  expect(reports).toEqual([reportOf(1)]);
}, 60_000);
