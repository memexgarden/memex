import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { openLocalPdf } from "@/features/core/tests/test-local-pdf";
import { newPdf } from "@/features/global-ui-state/ui/test-fixtures/test-pdf";
import { resolveSidebarPageSummary } from "@/features/in-page-ui/utils/sidebar-page-summary";
import { selectIsCurrentPageSaved } from "@/features/dashboard/ui/action-bar/global-subscriptions";
import type { PdfRendererContext } from "../utils/pdf-renderer-types";
import { saveEmbedPdfPaintedAnnotationSelector } from "../utils/embedpdf-selector-save";
import {
  DOCUMENT_ID,
  highlightAnnotation,
  PDF_ID,
} from "../utils/test-fixtures/embedpdf-fakes";
import { setCurrentPdfUnsavedReferenceForViewer } from "./page-document-helpers";

runOnTestServer();

it("saves a PDF from the disk with its uploaded file", async () => {
  const { globalLogic, hasPdfFile, library } = await openLocalPdf();

  await globalLogic.saveCurrentPage();

  const [pdf, ...others] = await library();
  expect(others).toEqual([]);
  expect(pdf.type).toBe("pdf");
  expect(await hasPdfFile(pdf.id)).toBe(true);
  expect(globalLogic.state.currentContentEntity).toBe(pdf.id);
}, 30_000);

it.each([true, false])(
  "links the first highlight of a PDF from the disk to the PDF (lookup failed: %s)",
  async (lookupFailed) => {
    const { bgModules, globalLogic, hasPdfFile, library, resolvedDocument } =
      await openLocalPdf(lookupFailed);
    const viewerUpdates: unknown[] = [];
    globalLogic.events.listen((event) => {
      if (event.type === "contentViewerEntityUpdated")
        viewerUpdates.push(event.entity);
    });

    await saveEmbedPdfPaintedAnnotationSelector({
      annotation: highlightAnnotation({ id: crypto.randomUUID() }),
      render: null,
      documentId: DOCUMENT_ID,
      context: {
        bgModules,
        events: globalLogic.events,
        globalLogic,
      } as unknown as PdfRendererContext,
      resolvedDocument,
    });

    const stored = await library();
    expect(stored.map(({ type }) => type)).toEqual(["pdf", "selector"]);
    const [pdf, selector] = stored;
    expect(await hasPdfFile(pdf.id)).toBe(true);
    expect(selector.metadata).toMatchObject({ target_id: pdf.id });
    expect(globalLogic.state.contentEntities[pdf.id]).toMatchObject({
      id: pdf.id,
      unsaved: false,
    });
    expect(globalLogic.state.currentContentEntity).toBe(pdf.id);
    expect(viewerUpdates).toContainEqual(
      expect.objectContaining({ id: pdf.id, unsaved: false }),
    );
  },
  30_000,
);

it.each(["note", "tag"])(
  "uploads local bytes for a %s after a failed library lookup",
  async (action) => {
    const { globalLogic, hasPdfFile, library, sql, firstUser } =
      await openLocalPdf(true);
    const noteId = crypto.randomUUID();
    if (action === "note") {
      await globalLogic.saveNoteToPage(
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Note" }] },
          ],
        },
        PDF_ID,
        noteId,
      );
    } else {
      await globalLogic.plugins.tags.addTagForContentEntity({
        contentId: PDF_ID,
        name: "Research",
      });
    }
    await expect
      .poll(async () => (await library()).some((item) => item.type === "pdf"), {
        timeout: 10_000,
      })
      .toBe(true);
    const stored = await library();
    const pdf = stored.find((item) => item.type === "pdf")!;
    expect(await hasPdfFile(pdf.id)).toBe(true);
    if (action === "note") {
      expect(stored.some((item) => item.id === noteId)).toBe(true);
    } else {
      const tags = await sql.query(
        "select tag_id from public.user_content_entity_tags where user_id = $1 and content_entity_id = $2",
        [firstUser.id, pdf.id],
      );
      expect(tags.rows).toHaveLength(1);
    }
  },
  30_000,
);

it.each(["page", "highlight"] as const)(
  "does not upload a PDF from the disk to the account of another tab (%s)",
  async (kind) => {
    const { globalLogic, resolvedDocument, ...app } = await openLocalPdf();
    // The viewer does not know the new account yet.
    await app.switchTo(app.second);

    const saving =
      kind === "page"
        ? globalLogic.saveCurrentPage()
        : saveEmbedPdfPaintedAnnotationSelector({
            annotation: highlightAnnotation({ id: crypto.randomUUID() }),
            render: null,
            documentId: DOCUMENT_ID,
            context: {
              bgModules: app.bgModules,
              events: globalLogic.events,
              globalLogic,
            } as unknown as PdfRendererContext,
            resolvedDocument,
          });
    // The page save shows its failure itself, and the highlight save rejects.
    await Promise.allSettled([saving]);

    expect(app.requests).not.toContain("prepare-pdf-source-upload");
    expect(app.requests).not.toContain("save-content-entity");
    expect(await app.libraryOfOtherAccount()).toEqual([]);
  },
  30_000,
);

it("re-prepares the local PDF upload when retrying a failed note draft", async () => {
  const app = await openLocalPdf();
  const { globalLogic, hasPdfFile, library, server } = app;
  const uploads = server.holdEach("prepare-pdf-source-upload");
  const noteId = crypto.randomUUID();

  const firstAttempt = globalLogic.saveNoteToPage(
    {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Retry note" }] },
      ],
    },
    PDF_ID,
    noteId,
  );
  const { fail } = await uploads.next(0);
  fail(new Error("upload offline"));
  await firstAttempt;

  expect(globalLogic.state.contentEntities[noteId]).toMatchObject({
    id: noteId,
    localSaveFailed: true,
  });
  expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(false);

  // A different file used to occupy this path. Its notes belong to that copy.
  globalLogic.addContentEntitiesToCache([
    {
      ...app.resolvedDocument.entity,
      id: crypto.randomUUID(),
      unsaved: false,
    },
  ]);
  const retrying = globalLogic.retryUnsavedAnnotationSaves([noteId]);
  const secondUpload = await uploads.next(1);
  secondUpload.release();
  const retryResult = await retrying;

  expect(retryResult).toEqual({ succeeded: [noteId], failed: [] });
  const stored = await library();
  const pdf = stored.find((item) => item.type === "pdf");
  expect(pdf).toBeDefined();
  expect(await hasPdfFile(pdf!.id)).toBe(true);
  expect(stored.some((item) => item.id === noteId)).toBe(true);
}, 30_000);

it("keeps the file available when a saved note references two revisions at the same path", async () => {
  const {
    globalLogic,
    bgModules,
    sql,
    firstUser,
    hasPdfFile,
    resolvedDocument,
  } = await openLocalPdf();
  const fingerprint = createHash("sha256")
    .update(await newPdf())
    .digest("hex");
  const otherId = mapPdfContentIdDeterministicSync({ fingerprint });
  await sql.query(
    "insert into public.content_entities(id,type,external_id,metadata) values ($1,'pdf',$2,$3)",
    [
      otherId,
      fingerprint,
      JSON.stringify({
        url: resolvedDocument.sourceUrl,
        canonical_fingerprint: fingerprint,
      }),
    ],
  );
  await sql.query(
    "insert into public.user_content_entities(user_id,content_id) values ($1,$2)",
    [firstUser.id, otherId],
  );
  const opened: string[] = [];
  globalLogic.events.listen((event) => {
    if (event.type === "contentViewerEntityUpdated")
      opened.push(event.entity.id);
  });
  const noteId = crypto.randomUUID();
  await globalLogic.saveNoteToPage(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Compare this version with " },
            { type: "memex-inline-reference", attrs: { contentId: otherId } },
          ],
        },
      ],
    },
    PDF_ID,
    noteId,
  );
  await expect
    .poll(
      async () => {
        const { contentEntities } =
          await bgModules.pageInteractions.getReferencedContentForContentId({
            contentId: noteId,
          });
        return Object.values(contentEntities ?? {})
          .filter((entity) => entity.type === "pdf")
          .map((entity) => entity.id);
      },
      { timeout: 10_000 },
    )
    .toHaveLength(2);
  expect(globalLogic.state.contentEntities[PDF_ID]).toMatchObject({
    unsaved: true,
  });
  expect(opened).toEqual([]);
  globalLogic.setViewerStorageReady(true);
  expect(
    resolveSidebarPageSummary({
      page: globalLogic.state.contentEntities[PDF_ID],
      isOptimisticallySaved: false,
      personalNoteCount: 1,
    }).isPageSaved,
  ).toBe(false);
  expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(false);
  expect(globalLogic.stageCurrentPageDelete()).toBe(false);
  await globalLogic.saveCurrentPage();
  expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(true);
  const [id] = opened;
  expect(globalLogic.stageCurrentPageDelete()).toBe(true);
  expect(globalLogic.state.pendingDeleteContentEntityId).toBe(id);
  expect(id).not.toBe(otherId);
  expect(id).not.toBe(PDF_ID);
  expect(await hasPdfFile(id!)).toBe(true);
}, 30_000);

it.each(["button", "highlight", "note"])(
  "retries a failed local PDF note against the stored PDF after saving with a %s",
  async (kind) => {
    const { globalLogic, library, resolvedDocument, server, bgModules } =
      await openLocalPdf();
    const uploads = server.holdEach("prepare-pdf-source-upload");
    const noteId = crypto.randomUUID();
    const firstAttempt = globalLogic.saveNoteToPage(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Retry after save" }],
          },
        ],
      },
      resolvedDocument.entity.id,
      noteId,
    );
    const firstUpload = await uploads.next(0);
    firstUpload.fail(new Error("upload down"));
    await firstAttempt;

    const savingPdf =
      kind === "button"
        ? globalLogic.saveCurrentPage()
        : kind === "note"
          ? globalLogic.saveNoteToPage(
              {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Another note" }],
                  },
                ],
              },
              resolvedDocument.entity.id,
              crypto.randomUUID(),
            )
          : saveEmbedPdfPaintedAnnotationSelector({
              annotation: highlightAnnotation({ id: crypto.randomUUID() }),
              render: null,
              documentId: DOCUMENT_ID,
              context: {
                bgModules,
                events: globalLogic.events,
                globalLogic,
              } as unknown as PdfRendererContext,
              resolvedDocument,
            });
    (await uploads.next(1)).release();
    await savingPdf;
    await expect
      .poll(() => globalLogic.state.currentContentEntity)
      .not.toBe(PDF_ID);

    const retried = await globalLogic.retryUnsavedAnnotationSaves([noteId]);
    expect(retried).toEqual({ succeeded: [noteId], failed: [] });
    const stored = await library();
    const pdf = stored.find((item) => item.type === "pdf");
    expect(pdf).toBeDefined();
    expect(stored.some((item) => item.id === noteId)).toBe(true);
  },
  30_000,
);

it("keeps another PDF's upload provider when a highlight on the first PDF finishes saving", async () => {
  const app = await openLocalPdf();
  const { bgModules, globalLogic, library, resolvedDocument, server } = app;
  const saves = server.holdEach("save-content-entity");
  const secondBytes = await newPdf();
  const secondId = crypto.randomUUID();
  const secondUrl = "file:///papers/second.pdf";
  const secondEntity = {
    ...resolvedDocument.entity,
    id: secondId,
    url: secondUrl,
    unsaved: true,
  };
  const secondResolved = {
    ...resolvedDocument,
    entity: secondEntity,
    sourceUrl: secondUrl,
    document: {
      ...resolvedDocument.document,
      getBytes: async () => secondBytes,
    },
  };

  const savingHighlight = saveEmbedPdfPaintedAnnotationSelector({
    annotation: highlightAnnotation({ id: crypto.randomUUID() }),
    render: null,
    documentId: DOCUMENT_ID,
    context: {
      bgModules,
      events: globalLogic.events,
      globalLogic,
    } as unknown as PdfRendererContext,
    resolvedDocument,
  });
  const firstSave = await saves.next(0);

  globalLogic.addContentEntitiesToCache([secondEntity]);
  globalLogic.setCurrentContentEntity(secondId);
  setCurrentPdfUnsavedReferenceForViewer({
    globalLogic,
    pageInteractions: bgModules.pageInteractions,
    resolvedDocument: secondResolved,
  });

  firstSave.release();
  await savingHighlight;

  const savingSecond = globalLogic.saveCurrentPage();
  const secondSave = await saves.next(1);
  secondSave.release();
  await savingSecond;

  const storedPdfs = (await library()).filter((item) => item.type === "pdf");
  expect(storedPdfs).toHaveLength(2);
  expect(globalLogic.state.currentContentEntity).toBe(
    storedPdfs.find((item) => item.metadata.url === secondUrl)?.id,
  );
}, 30_000);
