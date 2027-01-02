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

/** Postgres JSONB sorts object keys differently from JS object literals. */
function buildServerContent(pageId: string, text: string): JSONContent {
  return {
    content: [
      { attrs: { contentId: pageId }, type: "memex-reference" },
      { content: [{ text, type: "text" }], type: "paragraph" },
    ],
    type: "doc",
  };
}

function buildSavedNote(
  id: string,
  text: string,
  overrides: Partial<ReturnType<typeof buildAnnotationEntity>> = {},
) {
  return buildAnnotationEntity(id, text, {
    content: buildServerContent("page-1", text),
    user_id: "user-1",
    tag_ids: [],
    ...overrides,
  });
}

function buildOwnNoteResponse(params: {
  pageId?: string;
  notes: ReturnType<typeof buildAnnotationEntity>[];
  extraEntities?: ContentReferences["contentEntities"];
  noteRefs?: NonNullable<ContentReferences["referencesByContentEntityId"]>;
}): ContentReferences {
  const pageId = params.pageId ?? "page-1";
  const page = { ...buildPageEntity(pageId), unsaved: false };
  const referencesByContentEntityId: NonNullable<
    ContentReferences["referencesByContentEntityId"]
  > = {
    [pageId]: {
      contentEntityIds: params.notes.map((note) => ({ id: note.id })),
      tagIds: [],
    },
    ...Object.fromEntries(
      params.notes.map((note) => [
        note.id,
        { contentEntityIds: [{ id: pageId }], tagIds: note.tag_ids ?? [] },
      ]),
    ),
    ...params.noteRefs,
  };
  return {
    contentEntities: [page, ...params.notes, ...(params.extraEntities ?? [])],
    tagEntities: [],
    rootReferenceIds: params.notes.map((note) => note.id),
    referencesByContentEntityId,
  };
}

function buildSlowSaveDraft(params: {
  annotationId: string;
  pageId?: string;
  text: string;
  private?: boolean;
  tagIds?: string[];
  isUpdate?: boolean;
  savedAt?: number;
  baseUpdatedAt?: number;
}): UnsavedAnnotationSaveEntry {
  const pageId = params.pageId ?? "page-1";
  const base =
    params.baseUpdatedAt !== undefined
      ? { baseUpdatedAt: params.baseUpdatedAt }
      : {};
  return {
    annotationId: params.annotationId,
    targetContentId: pageId,
    referenceCacheKey: pageId,
    noteEntity: {
      ...buildAnnotationEntity(params.annotationId, "", {
        content: buildDraftContent(pageId, params.text),
        user_id: "user-1",
        tag_ids: params.tagIds ?? [],
        ...(params.private === true ? { private: true } : {}),
      }),
      unsaved: true,
      localSaveFailed: true,
      ...base,
    },
    relatedContentIds: [pageId],
    unsavedReferences: [
      {
        clientReferenceId: pageId,
        entity: { ...buildPageEntity(pageId), unsaved: true },
      },
    ],
    tag_ids: params.tagIds ?? [],
    isUpdate: params.isUpdate ?? false,
    savedAt: params.savedAt ?? 1,
    ...base,
  };
}

async function setupDraftLoadTest(
  stored: UnsavedAnnotationSaveEntry[],
  options?: {
    holdRead?: () => Promise<void> | undefined;
    ownReferences?: () => ContentReferences;
  },
) {
  const { localArea, localEntry } = createOutbox();
  const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
  await Effect.runPromise(
    globalUIStorage.setUnsavedAnnotationSaves({ entries: stored }),
  );
  const { remoteInterface } = new GlobalUIBackgroundLogic({
    globalUIStorage,
  } as never);
  let nextOwnReferences: ContentReferences =
    options?.ownReferences?.() ?? EMPTY_REFS;
  const harness = await setupGlobalUILogicTest({
    initialUser: buildTestUser({ id: "user-1" }),
    remote: {
      pageInteractions: {
        getReferencesForContentId: async (req: { noteAuthorScope?: string }) =>
          req.noteAuthorScope === "shared"
            ? EMPTY_REFS
            : (options?.ownReferences?.() ?? nextOwnReferences),
      },
      globalUI: {
        getUnsavedAnnotationSaves: async () => {
          const value = await remoteInterface.getUnsavedAnnotationSaves();
          await options?.holdRead?.();
          return value;
        },
        setUnsavedAnnotationSaves: remoteInterface.setUnsavedAnnotationSaves,
      },
    },
  });
  return {
    ...harness,
    globalUIStorage,
    setOwnReferences: (references: ContentReferences) => {
      nextOwnReferences = references;
    },
    getStored: async () => {
      const raw = await localEntry(DRAFTS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as UnsavedAnnotationSavesStorage;
      return parsed.entries ?? [];
    },
  };
}

describe("loading unsaved annotation drafts against raw authenticated server state", () => {
  it("clears a confirmed create backup on raw ownReferences load without shadowing note count", async () => {
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Self-hosted note",
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([draft]);
    globalLogic.addContentEntitiesToCache([
      { ...buildPageEntity("page-1"), unsaved: false },
    ]);
    globalLogic.setCurrentContentEntity("page-1");
    const sidebarNotes = new SidebarCurrentPageNotesLogic({
      globalReader: globalLogic.reader,
    });
    onTestFinished(() => sidebarNotes.cleanup());
    await sidebarNotes.initialize();

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Self-hosted note")],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);

    expect(globalLogic.state.contentEntities["page-1"]).not.toMatchObject({
      unsaved: true,
    });
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(globalLogic.state.contentEntities["note-1"]).not.toMatchObject({
      unsaved: true,
    });
    expect(sidebarNotes.state.noteCount).toBe(1);
    expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(true);
    expect(await getStored()).toEqual([]);
  });

  it("does not clear a backup on an initial cached match without a raw server response", async () => {
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text A",
      isUpdate: true,
      baseUpdatedAt: 100,
    });
    const { globalLogic, getStored } = await setupDraftLoadTest([draft]);
    globalLogic.addContentEntitiesAndReferencesToCache({
      entities: [
        { ...buildPageEntity("page-1"), unsaved: false },
        buildSavedNote("note-1", "Text A", { updated_at: 200 }),
      ],
      referencesByContentEntityId: {
        "page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
      },
    });

    await globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();

    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(await getStored()).toHaveLength(1);
  });

  it("preserves a newer edit written by another tab while confirming an older create backup", async () => {
    const readGate = Promise.withResolvers<void>();
    let held = false;
    const createA = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text A",
      isUpdate: false,
      savedAt: 1,
    });
    const newerEditB = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text B",
      isUpdate: true,
      savedAt: 2,
    });
    const { globalLogic, globalUIStorage, setOwnReferences, getStored } =
      await setupDraftLoadTest([createA], {
        holdRead: () => {
          if (held) return;
          held = true;
          return readGate.promise;
        },
      });
    setOwnReferences(
      buildOwnNoteResponse({ notes: [buildSavedNote("note-1", "Text A")] }),
    );

    const loading = globalLogic.loadNotesForContentId("page-1", true);
    await expect.poll(() => held).toBe(true);
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({
        entries: [newerEditB],
        change: {
          userId: "user-1",
          annotationId: "note-1",
          savedAt: 2,
          remove: false,
        },
      }),
    );
    readGate.resolve();
    await loading;

    expect(await getStored()).toMatchObject([
      { annotationId: "note-1", isUpdate: true, savedAt: 2 },
    ]);
  });

  it("clears a matching slow edit once raw server updated_at advances, keeping later remote edits clean", async () => {
    const slowEditB = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text B",
      isUpdate: true,
      baseUpdatedAt: 100,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([slowEditB]);
    globalLogic.setCurrentContentEntity("page-1");
    const sidebarNotes = new SidebarCurrentPageNotesLogic({
      globalReader: globalLogic.reader,
    });
    onTestFinished(() => sidebarNotes.cleanup());
    await sidebarNotes.initialize();

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Text B", { updated_at: 200 })],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(sidebarNotes.state.noteCount).toBe(1);
    expect(await getStored()).toEqual([]);

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Text C", { updated_at: 300 })],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(
      JSON.stringify(globalLogic.state.contentEntities["note-1"]),
    ).toContain("Text C");
    expect(await getStored()).toEqual([]);
  });

  it("preserves an ambiguous edit without baseUpdatedAt on matching A without overriding newer B or offering Retry", async () => {
    const ambiguousA = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text A",
      isUpdate: true,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([ambiguousA]);

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Text A", { updated_at: 200 })],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(await getStored()).toMatchObject([
      { annotationId: "note-1", matchedServerUpdatedAt: 200 },
    ]);

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Text B", { updated_at: 300 })],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(
      JSON.stringify(globalLogic.state.contentEntities["note-1"]),
    ).toContain("Text B");
    expect(await getStored()).toMatchObject([
      { annotationId: "note-1", matchedServerUpdatedAt: 200 },
    ]);
  });

  it("keeps pending back-to-A and legacy edits across partial refresh stamped B, then preserves them without Retry on newer B", async () => {
    const editBackToA = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Text A",
      isUpdate: true,
      baseUpdatedAt: 100,
    });
    const legacyPendingA = buildSlowSaveDraft({
      annotationId: "note-legacy",
      text: "Legacy A",
      isUpdate: true,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([editBackToA, legacyPendingA]);

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [buildSavedNote("note-1", "Text A", { updated_at: 100 })],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    globalLogic.addContentEntitiesToCache([
      buildSavedNote("note-legacy", "Legacy A", { updated_at: 100 }),
    ]);
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-1",
      "note-legacy",
    ]);

    // Content-less partial refresh stamped with B's newer updated_at merges
    // cached JSON with B's timestamp; it must never drop either pending backup.
    globalLogic.addContentEntitiesToCache([
      buildSavedNote("note-1", "", {
        content: { type: "doc", content: [] },
        updated_at: 200,
      }),
      buildSavedNote("note-legacy", "", {
        content: { type: "doc", content: [] },
        updated_at: 200,
      }),
    ]);
    await globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-1",
      "note-legacy",
    ]);

    setOwnReferences(
      buildOwnNoteResponse({
        notes: [
          buildSavedNote("note-1", "Text B", { updated_at: 200 }),
          buildSavedNote("note-legacy", "Legacy B", { updated_at: 200 }),
        ],
      }),
    );
    await globalLogic.loadNotesForContentId("page-1", true);
    for (const [id, remoteText, draftText] of [
      ["note-1", "Text B", "Text A"],
      ["note-legacy", "Legacy B", "Legacy A"],
    ] as const) {
      expect(globalLogic.state.contentEntities[id]).not.toHaveProperty(
        "localSaveFailed",
      );
      expect(JSON.stringify(globalLogic.state.contentEntities[id])).toContain(
        remoteText,
      );
      expect(globalLogic.state.preservedLocalNoteDraftsById[id]?.text).toBe(
        draftText,
      );
    }
    expect(await getStored()).toMatchObject([
      { annotationId: "note-1", matchedServerUpdatedAt: 200 },
      { annotationId: "note-legacy", matchedServerUpdatedAt: 200 },
    ]);
  });

  it("restores a draft that removes an excluded highlight relationship even when JSON matches", async () => {
    const draftWithoutHighlight = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Highlight note",
      isUpdate: true,
      baseUpdatedAt: 100,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([draftWithoutHighlight]);
    setOwnReferences(
      buildOwnNoteResponse({
        notes: [
          buildSavedNote("note-1", "Highlight note", { updated_at: 100 }),
        ],
        noteRefs: {
          "note-1": {
            contentEntityIds: [{ id: "page-1" }, { id: "selector-excluded" }],
            tagIds: [],
          },
        },
      }),
    );

    await globalLogic.loadNotesForContentId("page-1", true);

    expect(globalLogic.state.contentEntities["note-1"]).toMatchObject({
      localSaveFailed: true,
      unsaved: true,
    });
    expect(
      globalLogic.state.referencesByContentEntityId["note-1"]?.contentEntityIds,
    ).toEqual([{ id: "page-1" }]);
    expect(await getStored()).toHaveLength(1);
  });

  it("keeps unconfirmed edits when content, privacy, or tags differ without marking a saved page unsaved", async () => {
    const textDraft = buildSlowSaveDraft({
      annotationId: "note-text",
      text: "Second text",
      isUpdate: true,
      baseUpdatedAt: 200,
    });
    const privateDraft = buildSlowSaveDraft({
      annotationId: "note-private",
      text: "Same text",
      private: true,
      isUpdate: true,
      baseUpdatedAt: 200,
    });
    const taggedDraft = buildSlowSaveDraft({
      annotationId: "note-tagged",
      text: "Same text",
      tagIds: ["tag-1"],
      isUpdate: true,
      baseUpdatedAt: 200,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([textDraft, privateDraft, taggedDraft]);
    setOwnReferences(
      buildOwnNoteResponse({
        notes: [
          buildSavedNote("note-text", "First text", { updated_at: 200 }),
          buildSavedNote("note-private", "Same text", {
            private: false,
            updated_at: 200,
          }),
          buildSavedNote("note-tagged", "Same text", { updated_at: 200 }),
        ],
      }),
    );

    await globalLogic.loadNotesForContentId("page-1", true);

    expect(globalLogic.state.contentEntities["page-1"]).not.toMatchObject({
      unsaved: true,
    });
    expect(globalLogic.state.contentEntities["note-text"]).toMatchObject({
      localSaveFailed: true,
      unsaved: true,
    });
    expect(globalLogic.state.contentEntities["note-private"]).toMatchObject({
      localSaveFailed: true,
      private: true,
    });
    expect(globalLogic.state.contentEntities["note-tagged"]).toMatchObject({
      localSaveFailed: true,
      tag_ids: ["tag-1"],
    });
    expect((await getStored()).map((entry) => entry.annotationId)).toEqual([
      "note-text",
      "note-private",
      "note-tagged",
    ]);
  });

  it("still restores a failed draft when the server has no stored annotation", async () => {
    const draft = buildSlowSaveDraft({
      annotationId: "note-missing",
      pageId: "page-unsaved",
      text: "Never reached server",
    });
    const { globalLogic, getStored } = await setupDraftLoadTest([draft]);

    await globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();

    expect(globalLogic.state.contentEntities["page-unsaved"]).toMatchObject({
      unsaved: true,
    });
    expect(globalLogic.state.contentEntities["note-missing"]).toMatchObject({
      localSaveFailed: true,
      unsaved: true,
    });
    expect(await getStored()).toHaveLength(1);
  });

  it("does not copy unsaved draft content onto a content-less server refresh", async () => {
    const serverFirstText = buildSavedNote("note-1", "First text", {
      updated_at: 100,
    });
    const draft = buildSlowSaveDraft({
      annotationId: "note-1",
      text: "Second text",
      isUpdate: true,
      baseUpdatedAt: serverFirstText.updated_at,
    });
    const { globalLogic, setOwnReferences, getStored } =
      await setupDraftLoadTest([draft]);
    setOwnReferences(buildOwnNoteResponse({ notes: [serverFirstText] }));

    await globalLogic.loadNotesForContentId("page-1", true);
    expect(globalLogic.state.contentEntities["note-1"]).toMatchObject({
      localSaveFailed: true,
    });

    globalLogic.addContentEntitiesToCache([
      { ...serverFirstText, content: { type: "doc", content: [] } },
    ]);

    await expect
      .poll(() => globalLogic.state.contentEntities["note-1"])
      .toMatchObject({
        localSaveFailed: true,
        content: draft.noteEntity.content,
      });
    expect(await getStored()).toHaveLength(1);
  });
});
