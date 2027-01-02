/**
 * Server-side atomic stale-write rejection through the composed
 * `saveContentEntity` workflow: create-only, conditional update CAS on
 * `content_entities.updated_at`, concurrent race protection, ownership
 * privacy, and input validation.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ContentEntityNotSavableError } from "@app/common/features/page-interactions/utils/content-entity-not-savable-error";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import {
  STALE_ANNOTATION_CONFLICT_ERROR_CODE,
  StaleAnnotationConflictError,
} from "@app/common/features/annotations/types";
import { createContentSaveWorkflow } from "../../core/live/create-content-save-workflow";
import { saveContentEntity } from "./save-content-entity-logic";
import { useSaveContentDatabase } from "./test-save-content-database";

const db = useSaveContentDatabase();

function buildNoteDoc(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function createAnnotationSaver(userId = db.userId) {
  let workflow: ReturnType<typeof createContentSaveWorkflow> | undefined;
  const backend = db.createBackend({
    userId,
    respond: {
      "workflow.saveAnnotationContentEntity": (params) =>
        workflow!.saveAnnotationContentEntity(params as never),
      "workflow.resolveUnsavedReferencesForSave": (params) =>
        workflow!.resolveUnsavedReferencesForSave(params as never),
      "workflow.scheduleEnrichContentInvocation": () => undefined,
    },
  });
  workflow = createContentSaveWorkflow({
    storage: backend.deps.storage,
    services: backend.deps.services,
    selfHosted: false,
  });
  const save = (params: {
    annotationId: string;
    text: string;
    pageId?: string;
    tagIds?: string[];
    expectedUpdatedAt?: string | number | null;
    isUpdate?: boolean;
  }) =>
    saveContentEntity(
      {
        data: {
          id: params.annotationId,
          type: "annotation",
          content: buildNoteDoc(params.text),
          text: params.text,
          tag_ids: params.tagIds ?? [],
        },
        relatedContentIds: params.pageId ? [params.pageId] : [],
        ...(params.isUpdate !== undefined ? { isUpdate: params.isUpdate } : {}),
        ...(params.expectedUpdatedAt !== undefined
          ? { expectedUpdatedAt: params.expectedUpdatedAt }
          : {}),
      } as never,
      backend.deps,
    );

  return { save };
}

describe("saveContentEntity atomic stale-write rejection", () => {
  it("creates once with expectedUpdatedAt: null and rejects a stale duplicate create without overwriting newer revision B", async () => {
    const pageId = await db.addContent({
      type: "web",
      externalId: `https://example.com/${randomUUID()}`,
      inLibrary: true,
    });
    const noteId = randomUUID();
    const { save } = createAnnotationSaver();

    const created = await save({
      annotationId: noteId,
      text: "Note A",
      pageId,
      expectedUpdatedAt: null,
    });
    expect(created.entity.type).toBe("annotation");
    expect(created.entity.updated_at_iso).toBeTruthy();

    // Device 2 edits Note A -> Note B using A's server revision.
    const edited = await save({
      annotationId: noteId,
      text: "Note B",
      pageId,
      isUpdate: true,
      expectedUpdatedAt: created.entity.updated_at_iso!,
    });
    expect(edited.entity.updated_at_iso).toBeTruthy();

    // Browser 1 retries slow create A (expectedUpdatedAt: null): rejected atomically with 409.
    await expect(
      save({
        annotationId: noteId,
        text: "Note A",
        pageId,
        expectedUpdatedAt: null,
      }),
    ).rejects.toMatchObject({
      name: "StaleAnnotationConflictError",
      errorCode: STALE_ANNOTATION_CONFLICT_ERROR_CODE,
      httpStatus: 409,
    });

    const rows = await db.query<{ text: string }>(
      `select metadata->>'text' as text from public.content_entities where id = $1`,
      [noteId],
    );
    expect(rows).toEqual([{ text: "Note B" }]);
  });

  it("rejects a stale update atomically when the server revision has advanced to B", async () => {
    const pageId = await db.addContent({
      type: "web",
      externalId: `https://example.com/${randomUUID()}`,
      inLibrary: true,
    });
    const noteId = randomUUID();
    const { save } = createAnnotationSaver();

    const initial = await save({
      annotationId: noteId,
      text: "Initial",
      pageId,
      expectedUpdatedAt: null,
    });
    const editA = await save({
      annotationId: noteId,
      text: "Edit A",
      pageId,
      isUpdate: true,
      expectedUpdatedAt: initial.entity.updated_at_iso!,
    });
    await save({
      annotationId: noteId,
      text: "Edit B",
      pageId,
      isUpdate: true,
      expectedUpdatedAt: editA.entity.updated_at_iso!,
    });

    // Stale retry carrying initial's ISO timestamp is rejected.
    await expect(
      save({
        annotationId: noteId,
        text: "Edit A",
        pageId,
        isUpdate: true,
        expectedUpdatedAt: initial.entity.updated_at_iso!,
      }),
    ).rejects.toBeInstanceOf(StaleAnnotationConflictError);

    // Stale retry carrying an older epoch millisecond timestamp is also rejected.
    await expect(
      save({
        annotationId: noteId,
        text: "Edit A",
        pageId,
        isUpdate: true,
        expectedUpdatedAt: initial.entity.updated_at - 10_000,
      }),
    ).rejects.toBeInstanceOf(StaleAnnotationConflictError);

    const rows = await db.query<{ text: string }>(
      `select metadata->>'text' as text from public.content_entities where id = $1`,
      [noteId],
    );
    expect(rows).toEqual([{ text: "Edit B" }]);
  });

  it("allows only one winner when two concurrent updates race from the same expectedUpdatedAt", async () => {
    const pageId = await db.addContent({
      type: "web",
      externalId: `https://example.com/${randomUUID()}`,
      inLibrary: true,
    });
    const noteId = randomUUID();
    const { save } = createAnnotationSaver();

    const base = await save({
      annotationId: noteId,
      text: "Base text",
      pageId,
      expectedUpdatedAt: null,
    });
    const baseIso = base.entity.updated_at_iso!;

    const results = await Promise.allSettled([
      save({
        annotationId: noteId,
        text: "Concurrent A",
        pageId,
        isUpdate: true,
        expectedUpdatedAt: baseIso,
      }),
      save({
        annotationId: noteId,
        text: "Concurrent B",
        pageId,
        isUpdate: true,
        expectedUpdatedAt: baseIso,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      StaleAnnotationConflictError,
    );

    const winningText = (
      (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof save>>>)
        .value.entity as { text: string }
    ).text;
    const rows = await db.query<{ text: string }>(
      `select metadata->>'text' as text from public.content_entities where id = $1`,
      [noteId],
    );
    expect(rows).toEqual([{ text: winningText }]);
  });

  it("preserves 403 ownership denial instead of leaking existence with 409 when another user owns the note ID", async () => {
    const noteId = randomUUID();
    const ownerSaver = createAnnotationSaver(db.userId);
    await ownerSaver.save({
      annotationId: noteId,
      text: "Owner note",
      expectedUpdatedAt: null,
    });

    const otherUserId = await db.createUser();
    const otherSaver = createAnnotationSaver(otherUserId);

    await expect(
      otherSaver.save({
        annotationId: noteId,
        text: "Hijack attempt",
        expectedUpdatedAt: null,
      }),
    ).rejects.toBeInstanceOf(ContentEntityNotSavableError);
  });

  it("rejects invalid or out-of-range expectedUpdatedAt values with HTTP 400", async () => {
    const { save } = createAnnotationSaver();
    await expect(
      save({
        annotationId: randomUUID(),
        text: "Bad revision",
        expectedUpdatedAt: "not-a-timestamp",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    await expect(
      save({
        annotationId: randomUUID(),
        text: "Overflow revision",
        expectedUpdatedAt: 1e20,
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });
  });

  it("rolls back the annotation revision atomically when a later step in save_annotation_with_relationships fails", async () => {
    const pageId = await db.addContent({
      type: "web",
      externalId: `https://example.com/${randomUUID()}`,
      inLibrary: true,
    });
    const noteId = randomUUID();
    const { save } = createAnnotationSaver();

    const initial = await save({
      annotationId: noteId,
      text: "Original text",
      pageId,
      expectedUpdatedAt: null,
    });
    const initialIso = initial.entity.updated_at_iso!;

    // Trigger an FK failure inside save_annotation_with_relationships via a nonexistent tag ID.
    await withExpectedConsoleCalls({
      expectations: [
        {
          method: "error",
          messageIncludes: "user_content_entity_tags_tag_id_fkey",
          minCalls: 1,
          maxCalls: 1,
        },
      ],
      run: () =>
        expect(
          save({
            annotationId: noteId,
            text: "Partial update that must roll back",
            pageId,
            tagIds: [randomUUID()],
            isUpdate: true,
            expectedUpdatedAt: initialIso,
          }),
        ).rejects.toBeDefined(),
    });

    const rows = await db.query<{ text: string; updated_at: Date }>(
      `select metadata->>'text' as text, updated_at from public.content_entities where id = $1`,
      [noteId],
    );
    expect(rows[0]?.text).toBe("Original text");

    // Retrying with the original revision succeeds because nothing was partially committed.
    const retried = await save({
      annotationId: noteId,
      text: "Clean retry after rollback",
      pageId,
      isUpdate: true,
      expectedUpdatedAt: initialIso,
    });
    expect(retried.entity.type).toBe("annotation");
    const afterRows = await db.query<{ text: string }>(
      `select metadata->>'text' as text from public.content_entities where id = $1`,
      [noteId],
    );
    expect(afterRows).toEqual([{ text: "Clean retry after rollback" }]);
  });
});
