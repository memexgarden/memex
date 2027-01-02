/**
 * Server-side atomic stale-write rejection for annotation saves: create-only,
 * conditional update CAS on `content_entities.updated_at`, concurrent race
 * protection, and ownership privacy.
 */
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { ContentEntityNotSavableError } from "@app/common/features/page-interactions/utils/content-entity-not-savable-error";
import {
  STALE_ANNOTATION_CONFLICT_ERROR_CODE,
  StaleAnnotationConflictError,
} from "@app/common/features/annotations/types";
import { AnnotationSaveLogic } from "./annotation-save-logic";
import { useSaveContentDatabase } from "./test-save-content-database";

const db = useSaveContentDatabase();

function buildNoteDoc(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function createAnnotationSaver(userId = db.userId) {
  const backend = db.createBackend({ userId });
  const logic = new AnnotationSaveLogic({
    storage: backend.deps.storage,
    services: {
      backendSentry: backend.deps.services.backendSentry,
      workOwnership: backend.deps.services.workOwnership,
    },
  });
  const save = (params: {
    annotationId: string;
    text: string;
    pageId?: string;
    tagIds?: string[];
    expectedUpdatedAt?: string | number | null;
  }) =>
    Effect.runPromise(
      logic.saveAnnotationContentEntity({
        userId,
        payload: {
          data: {
            id: params.annotationId,
            type: "annotation",
            content: buildNoteDoc(params.text),
            text: params.text,
            tag_ids: params.tagIds ?? [],
          },
          relatedContentIds: params.pageId ? [params.pageId] : [],
          ...(params.expectedUpdatedAt !== undefined
            ? { expectedUpdatedAt: params.expectedUpdatedAt }
            : {}),
        },
        saveContentEntity: async () => {
          throw new Error("Unexpected nested saveContentEntity call");
        },
        operations: {
          resolveReferences: async ({ payload }) => ({
            payload,
            savedReferenceEntities: [],
          }),
          listClosedSegmentPages: () => Effect.succeed([]),
          completeStage: async () => undefined,
          completePipeline: async () => undefined,
          waitForStage: async () => undefined,
          invokeEnrichment: () => Effect.succeed(null),
          scheduleEnrichment: () => undefined,
        },
      }),
    );

  return { save };
}

describe("AnnotationSaveLogic atomic stale-write rejection", () => {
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
      expectedUpdatedAt: initial.entity.updated_at_iso!,
    });
    await save({
      annotationId: noteId,
      text: "Edit B",
      pageId,
      expectedUpdatedAt: editA.entity.updated_at_iso!,
    });

    // Stale retry carrying initial's ISO timestamp is rejected.
    await expect(
      save({
        annotationId: noteId,
        text: "Edit A",
        pageId,
        expectedUpdatedAt: initial.entity.updated_at_iso!,
      }),
    ).rejects.toBeInstanceOf(StaleAnnotationConflictError);

    // Stale retry carrying an older epoch millisecond timestamp is also rejected.
    await expect(
      save({
        annotationId: noteId,
        text: "Edit A",
        pageId,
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
        expectedUpdatedAt: baseIso,
      }),
      save({
        annotationId: noteId,
        text: "Concurrent B",
        pageId,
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

  it("rejects an invalid expectedUpdatedAt with HTTP 400", async () => {
    const { save } = createAnnotationSaver();
    await expect(
      save({
        annotationId: randomUUID(),
        text: "Bad revision",
        expectedUpdatedAt: "not-a-timestamp",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });
  });
});
