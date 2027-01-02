// @vitest-environment happy-dom
import { locks } from "node:worker_threads";
import { Effect } from "effect";
import { describe, expect, it, onTestFinished } from "vitest";
import type { JSONContent } from "@tiptap/core";
import type { ContentReferences } from "@app/common/features/page-interactions/types";
import { selectIsCurrentPageSaved } from "@/features/dashboard/ui/action-bar/global-subscriptions";
import { SidebarCurrentPageNotesLogic } from "@/features/in-page-ui/ui/sidebar/sidebar-current-page-notes-logic";
import { createOutbox } from "@/features/page-interactions/logic/test-save-outbox";
import { GlobalUIBackgroundLogic } from "../logic/global-ui-background-logic";
import { GlobalUIStorage } from "../storage/global-ui-storage";
import type {
  UnsavedAnnotationSaveEntry,
  UnsavedAnnotationSavesStorage,
} from "./annotation-save-types";
import {
  buildAnnotationEntity,
  buildPageEntity,
  buildTestUser,
  setupGlobalUILogicTest,
} from "./test-fixtures/global-ui-harness";

const DRAFTS_KEY = "memex-unsaved-annotation-saves-v1";
const EMPTY_REFS: ContentReferences = { contentEntities: [], tagEntities: [] };

function buildDraftContent(pageId: string, text: string): JSONContent {
  return {
    type: "doc",
    content: [
      { type: "memex-reference", attrs: { contentId: pageId } },
      { type: "paragraph", content: [{ type: "text", text }] },
    ],
  };
}

function buildServerContent(pageId: string, text: string): JSONContent {
  return {
    content: [
      { attrs: { contentId: pageId }, type: "memex-reference" },
      { content: [{ text, type: "text" }], type: "paragraph" },
    ],
    type: "doc",
  };
}

function buildSavedNote(id: string, text: string, content: JSONContent) {
  return buildAnnotationEntity(id, text, {
    content,
    user_id: "user-1",
    tag_ids: [],
  });
}

function buildSlowSaveDraft(params: {
  annotationId: string;
  pageId: string;
  text: string;
  pageUrl?: string;
  pageExternalId?: string;
  savedAt?: number;
  content?: JSONContent;
  extraUnsavedReferences?: UnsavedAnnotationSaveEntry["unsavedReferences"];
}): UnsavedAnnotationSaveEntry {
  const page = buildPageEntity(params.pageId, {
    ...(params.pageUrl ? { url: params.pageUrl } : {}),
    ...(params.pageExternalId ? { external_id: params.pageExternalId } : {}),
  });
  return {
    annotationId: params.annotationId,
    targetContentId: params.pageId,
    referenceCacheKey: params.pageId,
    noteEntity: {
      ...buildAnnotationEntity(params.annotationId, "", {
        content:
          params.content ?? buildDraftContent(params.pageId, params.text),
        user_id: "user-1",
        tag_ids: [],
      }),
      unsaved: true,
      localSaveFailed: true,
    },
    relatedContentIds: [params.pageId],
    unsavedReferences: [
      {
        clientReferenceId: params.pageId,
        entity: { ...page, unsaved: true },
      },
      ...(params.extraUnsavedReferences ?? []),
    ],
    tag_ids: [],
    isUpdate: false,
    savedAt: params.savedAt ?? 1,
  };
}

async function setupDraftIdentityTest(stored: UnsavedAnnotationSaveEntry[]) {
  const { localArea, localEntry } = createOutbox();
  const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
  await Effect.runPromise(
    globalUIStorage.setUnsavedAnnotationSaves({ entries: stored }),
  );
  const { remoteInterface } = new GlobalUIBackgroundLogic({
    globalUIStorage,
  } as never);
  let nextOwnReferences: ContentReferences = EMPTY_REFS;
  const harness = await setupGlobalUILogicTest({
    initialUser: buildTestUser({ id: "user-1" }),
    remote: {
      pageInteractions: {
        getReferencesForContentId: async (req: { noteAuthorScope?: string }) =>
          req.noteAuthorScope === "shared" ? EMPTY_REFS : nextOwnReferences,
      },
      globalUI: {
        getUnsavedAnnotationSaves: remoteInterface.getUnsavedAnnotationSaves,
        setUnsavedAnnotationSaves: remoteInterface.setUnsavedAnnotationSaves,
      },
    },
  });
  return {
    ...harness,
    loadOwnNotes: async (pageId: string, references: ContentReferences) => {
      nextOwnReferences = references;
      await harness.globalLogic.loadNotesForContentId(pageId, true);
    },
    getStored: async () => {
      const raw = await localEntry(DRAFTS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as UnsavedAnnotationSavesStorage;
      return parsed.entries ?? [];
    },
  };
}

describe("reference identity for stored annotation drafts", () => {
  it("does not shadow a saved note when the remapped reference resolves to the same source page", async () => {
    const sharedUrl =
      "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
    const externalId =
      "developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      pageId: "client-page-1",
      pageUrl: `${sharedUrl}/`,
      pageExternalId: externalId,
      text: "Remapped page note",
    });
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([draft]);
    const savedPage = {
      ...buildPageEntity("server-page-1", {
        url: sharedUrl,
        external_id: externalId,
      }),
      unsaved: false,
    };
    const savedNote = buildSavedNote(
      "note-1",
      "Remapped page note",
      buildServerContent("server-page-1", "Remapped page note"),
    );

    await loadOwnNotes("server-page-1", {
      contentEntities: [savedPage, savedNote],
      tagEntities: [],
      referencesByContentEntityId: {
        "server-page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
        "note-1": { contentEntityIds: [{ id: "server-page-1" }], tagIds: [] },
      },
    });

    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(await getStored()).toEqual([]);
  });

  it("clears a confirmed create backup when a saved PDF alias proves the remapped reference identity", async () => {
    const draft = buildSlowSaveDraft({
      annotationId: "note-pdf",
      pageId: "pdf-draft-1",
      text: "PDF finding",
    });
    draft.unsavedReferences = [
      {
        clientReferenceId: "pdf-draft-1",
        entity: {
          id: "pdf-draft-1",
          type: "pdf",
          title: "Paper",
          url: "file:///papers/a.pdf",
          created_at: 1,
          updated_at: 1,
          unsaved: true,
        } as never,
      },
    ];
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([draft]);
    globalLogic["parts"].annotationSaveQueue.rememberSavedPdf(
      "pdf-draft-1",
      "pdf-server-1",
    );

    await loadOwnNotes("pdf-server-1", {
      contentEntities: [
        buildSavedNote(
          "note-pdf",
          "PDF finding",
          buildServerContent("pdf-server-1", "PDF finding"),
        ),
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "pdf-server-1": { contentEntityIds: [{ id: "note-pdf" }], tagIds: [] },
        "note-pdf": { contentEntityIds: [{ id: "pdf-server-1" }], tagIds: [] },
      },
    });

    expect(globalLogic.state.contentEntities["note-pdf"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(await getStored()).toEqual([]);
  });

  it("requires matching PDF fingerprints and rejects conflicting or URL-only PDF remaps", async () => {
    const pdfUrl = "https://example.com/papers/report.pdf";
    const pdfExternalId = "example.com/papers/report.pdf";
    const buildPdfDraft = (
      annotationId: string,
      draftPdfId: string,
      fingerprint?: string,
    ) => {
      const draft = buildSlowSaveDraft({
        annotationId,
        pageId: draftPdfId,
        text: "PDF note",
      });
      draft.unsavedReferences = [
        {
          clientReferenceId: draftPdfId,
          entity: {
            id: draftPdfId,
            type: "pdf",
            title: "Report",
            url: pdfUrl,
            external_id: pdfExternalId,
            ...(fingerprint ? { canonical_fingerprint: fingerprint } : {}),
            created_at: 1,
            updated_at: 1,
            unsaved: true,
          } as never,
        },
      ];
      return draft;
    };
    const conflictDraft = buildPdfDraft(
      "note-conflict",
      "pdf-draft-v2",
      "fp-2",
    );
    const urlOnlyDraft = buildPdfDraft("note-url-only", "pdf-draft-nofp");
    const matchDraft = buildPdfDraft("note-match", "pdf-draft-v1", "fp-1");
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([conflictDraft, urlOnlyDraft, matchDraft]);
    const serverPdf = {
      id: "pdf-server-v1",
      type: "pdf",
      title: "Report",
      url: pdfUrl,
      external_id: pdfExternalId,
      canonical_fingerprint: "fp-1",
      created_at: 1,
      updated_at: 1,
      unsaved: false,
    };
    const serverNote = (id: string) =>
      buildSavedNote(
        id,
        "PDF note",
        buildServerContent("pdf-server-v1", "PDF note"),
      );

    await loadOwnNotes("pdf-server-v1", {
      contentEntities: [
        serverPdf as never,
        serverNote("note-conflict"),
        serverNote("note-url-only"),
        serverNote("note-match"),
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "pdf-server-v1": {
          contentEntityIds: [
            { id: "note-conflict" },
            { id: "note-url-only" },
            { id: "note-match" },
          ],
          tagIds: [],
        },
        "note-conflict": {
          contentEntityIds: [{ id: "pdf-server-v1" }],
          tagIds: [],
        },
        "note-url-only": {
          contentEntityIds: [{ id: "pdf-server-v1" }],
          tagIds: [],
        },
        "note-match": {
          contentEntityIds: [{ id: "pdf-server-v1" }],
          tagIds: [],
        },
      },
    });

    for (const id of ["note-conflict", "note-url-only"]) {
      expect(globalLogic.state.contentEntities[id]).not.toHaveProperty(
        "localSaveFailed",
      );
      expect(globalLogic.state.preservedLocalNoteDraftsById[id]).toMatchObject({
        text: "PDF note",
        hasNonTextConflict: true,
      });
    }
    expect(globalLogic.state.contentEntities["note-match"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(
      globalLogic.state.preservedLocalNoteDraftsById["note-match"],
    ).toBeUndefined();
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-conflict",
      "note-url-only",
    ]);
  });

  it("keeps a draft when the server note has the same ID and text but points to a different page", async () => {
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      pageId: "client-page-b",
      pageUrl: "https://example.com/page-b",
      pageExternalId: "example.com/page-b",
      text: "Same text",
    });
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([draft]);
    const differentServerPage = {
      ...buildPageEntity("server-page-a", {
        url: "https://example.com/page-a",
        external_id: "example.com/page-a",
      }),
      unsaved: false,
    };
    const serverNote = buildSavedNote(
      "note-1",
      "Same text",
      buildServerContent("server-page-a", "Same text"),
    );

    await loadOwnNotes("server-page-a", {
      contentEntities: [differentServerPage, serverNote],
      tagEntities: [],
      referencesByContentEntityId: {
        "server-page-a": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
      },
    });

    expect(globalLogic.state.contentEntities["note-1"]).toMatchObject({
      localSaveFailed: true,
      content: draft.noteEntity.content,
    });
    expect(await getStored()).toHaveLength(1);
  });

  it("keeps a draft when the remapped server reference is uncached or is a different selector", async () => {
    const unknownPageDraft = buildSlowSaveDraft({
      annotationId: "note-unknown-ref",
      pageId: "client-page-1",
      pageUrl: "https://example.com/page-1",
      text: "Same text",
    });
    const selectorDraft = buildSlowSaveDraft({
      annotationId: "note-selector",
      pageId: "page-1",
      text: "Same text",
      content: {
        type: "doc",
        content: [
          {
            type: "memex-reference",
            attrs: { selectorId: "client-selector-b" },
          },
          { type: "paragraph", content: [{ type: "text", text: "Same text" }] },
        ],
      },
      extraUnsavedReferences: [
        {
          clientReferenceId: "client-selector-b",
          entity: {
            id: "client-selector-b",
            type: "selector",
            selector_type: "text_selector",
            target_id: "page-1",
            quote: "Second quote",
          } as never,
        },
      ],
    });
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([unknownPageDraft, selectorDraft]);
    const savedPage = { ...buildPageEntity("page-1"), unsaved: false };
    const serverSelector = {
      id: "server-selector-a",
      type: "selector",
      selector_type: "text_selector",
      target_id: "page-1",
      quote: "First quote",
    };

    await loadOwnNotes("page-1", {
      contentEntities: [
        savedPage,
        serverSelector as never,
        buildSavedNote(
          "note-unknown-ref",
          "Same text",
          buildServerContent("uncached-server-page", "Same text"),
        ),
        buildSavedNote("note-selector", "Same text", {
          type: "doc",
          content: [
            {
              type: "memex-reference",
              attrs: { selectorId: "server-selector-a" },
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Same text" }],
            },
          ],
        }),
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "page-1": {
          contentEntityIds: [
            { id: "note-unknown-ref" },
            { id: "note-selector" },
          ],
          tagIds: [],
        },
      },
    });

    expect(globalLogic.state.contentEntities["note-unknown-ref"]).toMatchObject(
      { localSaveFailed: true },
    );
    expect(globalLogic.state.contentEntities["note-selector"]).toMatchObject({
      localSaveFailed: true,
    });
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-unknown-ref",
      "note-selector",
    ]);
  });

  it("keeps a draft when two draft reference IDs collapse to one or one splits into two", async () => {
    const sharedUrl = "https://example.com/shared";
    const collapsingDraft = buildSlowSaveDraft({
      annotationId: "note-collapse",
      pageId: "client-page-1",
      pageUrl: sharedUrl,
      text: "Same text",
      content: {
        type: "doc",
        content: [
          { type: "memex-reference", attrs: { contentId: "client-page-1" } },
          { type: "memex-reference", attrs: { contentId: "client-page-2" } },
          { type: "paragraph", content: [{ type: "text", text: "Same text" }] },
        ],
      },
      extraUnsavedReferences: [
        {
          clientReferenceId: "client-page-2",
          entity: {
            ...buildPageEntity("client-page-2", { url: sharedUrl }),
            unsaved: true,
          },
        },
      ],
    });
    const splittingDraft = buildSlowSaveDraft({
      annotationId: "note-split",
      pageId: "client-page-1",
      pageUrl: sharedUrl,
      text: "Same text",
      content: {
        type: "doc",
        content: [
          { type: "memex-reference", attrs: { contentId: "client-page-1" } },
          { type: "memex-reference", attrs: { contentId: "client-page-1" } },
          { type: "paragraph", content: [{ type: "text", text: "Same text" }] },
        ],
      },
    });
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([collapsingDraft, splittingDraft]);

    await loadOwnNotes("server-page-1", {
      contentEntities: [
        {
          ...buildPageEntity("server-page-1", { url: sharedUrl }),
          unsaved: false,
        },
        {
          ...buildPageEntity("server-page-2", { url: sharedUrl }),
          unsaved: false,
        },
        buildSavedNote("note-collapse", "Same text", {
          type: "doc",
          content: [
            { type: "memex-reference", attrs: { contentId: "server-page-1" } },
            { type: "memex-reference", attrs: { contentId: "server-page-1" } },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Same text" }],
            },
          ],
        }),
        buildSavedNote("note-split", "Same text", {
          type: "doc",
          content: [
            { type: "memex-reference", attrs: { contentId: "server-page-1" } },
            { type: "memex-reference", attrs: { contentId: "server-page-2" } },
            {
              type: "paragraph",
              content: [{ type: "text", text: "Same text" }],
            },
          ],
        }),
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "server-page-1": {
          contentEntityIds: [{ id: "note-collapse" }, { id: "note-split" }],
          tagIds: [],
        },
      },
    });

    expect(globalLogic.state.contentEntities["note-collapse"]).toMatchObject({
      localSaveFailed: true,
    });
    expect(globalLogic.state.contentEntities["note-split"]).toMatchObject({
      localSaveFailed: true,
    });
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-collapse",
      "note-split",
    ]);
  });

  it("ignores incoming replies, quotes, and optimistic refs when confirming a saved create backup", async () => {
    const sharedUrl =
      "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
    const externalId =
      "developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      pageId: "client-page-1",
      pageUrl: `${sharedUrl}/`,
      pageExternalId: externalId,
      text: "Note with replies",
    });
    const { globalLogic, loadOwnNotes, getStored } =
      await setupDraftIdentityTest([draft]);

    await globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();
    expect(globalLogic.state.contentEntities["client-page-1"]).toMatchObject({
      unsaved: true,
    });

    const savedPage = {
      ...buildPageEntity("server-page-1", {
        url: sharedUrl,
        external_id: externalId,
      }),
      unsaved: false,
    };
    const savedNote = buildSavedNote(
      "note-1",
      "Note with replies",
      buildServerContent("server-page-1", "Note with replies"),
    );
    globalLogic.addContentEntitiesToCache([savedPage]);
    globalLogic.setCurrentContentEntity("server-page-1");

    const sidebarNotes = new SidebarCurrentPageNotesLogic({
      globalReader: globalLogic.reader,
    });
    onTestFinished(() => sidebarNotes.cleanup());
    await sidebarNotes.initialize();

    await loadOwnNotes("server-page-1", {
      contentEntities: [savedPage, savedNote],
      tagEntities: [],
      referencesByContentEntityId: {
        "server-page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
        "note-1": {
          contentEntityIds: [
            { id: "server-page-1" },
            { id: "reply-1", type: "reply" },
            { id: "quote-1", type: "quote" },
          ],
          tagIds: [],
        },
      },
    });

    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(sidebarNotes.state.noteCount).toBe(1);
    expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(true);
    expect(await getStored()).toEqual([]);
  });
});
