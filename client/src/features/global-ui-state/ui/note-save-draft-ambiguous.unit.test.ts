// @vitest-environment happy-dom
import { locks } from "node:worker_threads";
import { Effect } from "effect";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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

const draftDoc = (pageId: string, text: string): JSONContent => ({
  type: "doc",
  content: [
    { type: "memex-reference", attrs: { contentId: pageId } },
    { type: "paragraph", content: [{ type: "text", text }] },
  ],
});

const serverDoc = (pageId: string, text: string): JSONContent => ({
  content: [
    { attrs: { contentId: pageId }, type: "memex-reference" },
    { content: [{ text, type: "text" }], type: "paragraph" },
  ],
  type: "doc",
});

function buildDraft(params: {
  annotationId: string;
  text: string;
  userId?: string;
  savedAt?: number;
  baseUpdatedAt?: number;
}): UnsavedAnnotationSaveEntry {
  const userId = params.userId ?? "user-1";
  const page = buildPageEntity("page-1");
  return {
    annotationId: params.annotationId,
    targetContentId: "page-1",
    referenceCacheKey: "page-1",
    noteEntity: {
      ...buildAnnotationEntity(params.annotationId, "", {
        content: draftDoc("page-1", params.text),
        user_id: userId,
        tag_ids: [],
      }),
      unsaved: true,
      localSaveFailed: true,
      ...(params.baseUpdatedAt !== undefined
        ? { baseUpdatedAt: params.baseUpdatedAt }
        : {}),
    },
    relatedContentIds: ["page-1"],
    unsavedReferences: [
      { clientReferenceId: "page-1", entity: { ...page, unsaved: true } },
    ],
    tag_ids: [],
    isUpdate: true,
    savedAt: params.savedAt ?? 1,
    ...(params.baseUpdatedAt !== undefined
      ? { baseUpdatedAt: params.baseUpdatedAt }
      : {}),
  };
}

function buildOwnResponse(
  notes: ReturnType<typeof buildAnnotationEntity>[],
): ContentReferences {
  const page = { ...buildPageEntity("page-1"), unsaved: false };
  return {
    contentEntities: [page, ...notes],
    tagEntities: [],
    rootReferenceIds: notes.map((note) => note.id),
    referencesByContentEntityId: {
      "page-1": {
        contentEntityIds: notes.map((note) => ({ id: note.id })),
        tagIds: [],
      },
      ...Object.fromEntries(
        notes.map((note) => [
          note.id,
          { contentEntityIds: [{ id: "page-1" }], tagIds: [] },
        ]),
      ),
    },
  };
}

async function createClient(params: {
  globalUIStorage: GlobalUIStorage;
  getOwnReferences: () => ContentReferences;
  holdRead?: () => Promise<void> | undefined;
  onSave?: () => Promise<unknown>;
  failSetDrafts?: () => Error | undefined;
}) {
  const { remoteInterface } = new GlobalUIBackgroundLogic({
    globalUIStorage: params.globalUIStorage,
  } as never);
  const capturedErrors: unknown[] = [];
  const showErrors: Array<{ errorCategory?: string; message: string }> = [];
  const harness = await setupGlobalUILogicTest({
    initialUser: buildTestUser({ id: "user-1" }),
    remote: {
      pageInteractions: {
        getReferencesForContentId: async (req: { noteAuthorScope?: string }) =>
          req.noteAuthorScope === "shared"
            ? EMPTY_REFS
            : params.getOwnReferences(),
        ...(params.onSave
          ? { saveAnnotationWithRelationships: async () => params.onSave?.() }
          : {}),
      },
      globalUI: {
        getUnsavedAnnotationSaves: async () => {
          const value = await remoteInterface.getUnsavedAnnotationSaves();
          await params.holdRead?.();
          return value;
        },
        setUnsavedAnnotationSaves: async (value: unknown) => {
          const error = params.failSetDrafts?.();
          if (error) throw error;
          return remoteInterface.setUnsavedAnnotationSaves(value as never);
        },
      },
    },
  });
  harness.bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") capturedErrors.push(event);
  });
  harness.globalLogic.events.listen((event) => {
    if (event.type === "showError") {
      showErrors.push({
        errorCategory: event.errorCategory,
        message: event.message,
      });
    }
  });
  return { ...harness, capturedErrors, showErrors };
}

describe("ambiguous edit backups after witnessing a matching server read", () => {
  it("exposes a preserved revert copy when B lands after another tab matched A, respects account switches, and keeps newer edits recoverable", async () => {
    const { localArea, localEntry } = createOutbox();
    const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
    const draftA = buildDraft({
      annotationId: "note-1",
      text: "Text A",
      savedAt: 1,
    });
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({ entries: [draftA] }),
    );
    const getStored = async () => {
      const raw = await localEntry(DRAFTS_KEY);
      if (!raw) return [];
      return (JSON.parse(raw) as UnsavedAnnotationSavesStorage).entries ?? [];
    };

    const serverNote = (text: string, updatedAt: number) =>
      buildAnnotationEntity("note-1", text, {
        content: serverDoc("page-1", text),
        user_id: "user-1",
        tag_ids: [],
        updated_at: updatedAt,
      });

    // Another tab reads A before slow edit B lands and records the match marker.
    let ownRefs = buildOwnResponse([serverNote("Text A", 200)]);
    const tab2 = await createClient({
      globalUIStorage,
      getOwnReferences: () => ownRefs,
    });
    await tab2.globalLogic.loadNotesForContentId("page-1", true);

    expect(tab2.globalLogic.state.contentEntities["note-1"]).not.toHaveProperty(
      "localSaveFailed",
    );
    expect(tab2.globalLogic.state.preservedLocalNoteDraftsById).toEqual({});
    expect(await getStored()).toMatchObject([
      { annotationId: "note-1", savedAt: 1, matchedServerUpdatedAt: 200 },
    ]);
    expect(
      await Effect.runPromise(
        globalUIStorage.hasDraft({
          userId: "user-1",
          annotationId: "note-1",
          savedAt: 1,
        }),
      ),
    ).toBe(false);

    // If the server returns identical text with a different tag, no text conflict banner is shown.
    ownRefs = buildOwnResponse([
      buildAnnotationEntity("note-1", "Text A", {
        content: serverDoc("page-1", "Text A"),
        user_id: "user-1",
        tag_ids: ["tag-remote"],
        updated_at: 250,
      }),
    ]);
    await tab2.globalLogic.loadNotesForContentId("page-1", true);
    expect(tab2.globalLogic.state.preservedLocalNoteDraftsById).toEqual({});

    // Slow edit B lands; a fresh reloaded client shows server B cleanly without
    // Retry while exposing A as a read-only preserved local draft copy.
    const saveSpy = vi.fn(async () => ({ entities: [] }));
    ownRefs = buildOwnResponse([serverNote("Text B", 300)]);
    const freshClient = await createClient({
      globalUIStorage,
      getOwnReferences: () => ownRefs,
      onSave: saveSpy,
    });

    await freshClient.globalLogic.loadUnsavedAnnotationSavesFromLocalStorage();
    expect(
      freshClient.globalLogic.state.contentEntities["note-1"],
    ).toBeUndefined();
    expect(freshClient.globalLogic.state.preservedLocalNoteDraftsById).toEqual(
      {},
    );
    expect(await freshClient.globalLogic.retryUnsavedAnnotationSaves()).toEqual(
      {
        succeeded: [],
        failed: [],
      },
    );
    expect(
      await freshClient.globalLogic.retryUnsavedAnnotationSaves(["note-1"]),
    ).toEqual({ succeeded: [], failed: [] });
    expect(saveSpy).not.toHaveBeenCalled();

    await freshClient.globalLogic.loadNotesForContentId("page-1", true);
    expect(
      freshClient.globalLogic.state.contentEntities["note-1"],
    ).not.toHaveProperty("localSaveFailed");
    expect(
      JSON.stringify(freshClient.globalLogic.state.contentEntities["note-1"]),
    ).toContain("Text B");
    expect(freshClient.globalLogic.state.preservedLocalNoteDraftsById).toEqual({
      "note-1": {
        userId: "user-1",
        savedAt: 1,
        text: "Text A",
        content: draftA.noteEntity.content,
      },
    });

    // Switching accounts clears preserved drafts immediately so user-2 never sees user-1's copy.
    freshClient.globalLogic.acceptAuthenticatedUser(
      buildTestUser({ id: "user-2" }),
    );
    expect(freshClient.globalLogic.state.preservedLocalNoteDraftsById).toEqual(
      {},
    );

    // Switching back to user-1 and reloading still surfaces the preserved copy.
    freshClient.globalLogic.acceptAuthenticatedUser(
      buildTestUser({ id: "user-1" }),
    );
    await freshClient.globalLogic.loadNotesForContentId("page-1", true);
    expect(
      freshClient.globalLogic.state.preservedLocalNoteDraftsById["note-1"]
        ?.text,
    ).toBe("Text A");

    // A newer genuine local edit replaces the preserved copy and stays recoverable.
    const genuineEditC = buildDraft({
      annotationId: "note-1",
      text: "Text C",
      savedAt: 2,
      baseUpdatedAt: 300,
    });
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({
        entries: [genuineEditC],
        change: {
          userId: "user-1",
          annotationId: "note-1",
          savedAt: 2,
          remove: false,
        },
      }),
    );
    await freshClient.globalLogic.loadNotesForContentId("page-1", true);
    expect(freshClient.globalLogic.state.preservedLocalNoteDraftsById).toEqual(
      {},
    );
    expect(
      freshClient.globalLogic.state.contentEntities["note-1"],
    ).toMatchObject({
      localSaveFailed: true,
      content: genuineEditC.noteEntity.content,
    });
  });

  it("reports match-marker storage failures to errorHandling and the user while still blocking unsafe retries", async () => {
    const { localArea } = createOutbox();
    const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
    const draftA = buildDraft({
      annotationId: "note-1",
      text: "Text A",
      savedAt: 1,
    });
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({ entries: [draftA] }),
    );

    const storageFailure = new Error("Quota exceeded");
    const saveSpy = vi.fn(async () => ({ entities: [] }));
    const serverNote = (text: string, updatedAt: number) =>
      buildAnnotationEntity("note-1", text, {
        content: serverDoc("page-1", text),
        user_id: "user-1",
        tag_ids: [],
        updated_at: updatedAt,
      });
    let ownRefs = buildOwnResponse([serverNote("Text A", 200)]);
    const client = await createClient({
      globalUIStorage,
      getOwnReferences: () => ownRefs,
      onSave: saveSpy,
      failSetDrafts: () => storageFailure,
    });

    await client.globalLogic.loadNotesForContentId("page-1", true);

    expect(client.capturedErrors).toContainEqual(
      expect.objectContaining({
        error: storageFailure,
        options: expect.objectContaining({
          context: "global-ui-state:reconcile-unsaved-notes",
          errorClass: "red",
        }),
      }),
    );
    expect(client.showErrors).toContainEqual(
      expect.objectContaining({ errorCategory: "red" }),
    );
    expect(await client.globalLogic.retryUnsavedAnnotationSaves()).toEqual({
      succeeded: [],
      failed: [],
    });
    expect(
      await client.globalLogic.retryUnsavedAnnotationSaves(["note-1"]),
    ).toEqual({ succeeded: [], failed: [] });
    expect(saveSpy).not.toHaveBeenCalled();

    ownRefs = buildOwnResponse([serverNote("Text B", 300)]);
    await client.globalLogic.loadNotesForContentId("page-1", true);
    expect(
      client.globalLogic.state.contentEntities["note-1"],
    ).not.toHaveProperty("localSaveFailed");
    expect(
      client.globalLogic.state.preservedLocalNoteDraftsById["note-1"]?.text,
    ).toBe("Text A");
  });

  it("compare-and-sets matchedServerUpdatedAt without overwriting a newer write or another owner's draft", async () => {
    const { localArea, localEntry } = createOutbox();
    const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
    const draftA = buildDraft({
      annotationId: "note-1",
      text: "Text A",
      userId: "user-1",
      savedAt: 1,
    });
    const otherOwnerDraft = buildDraft({
      annotationId: "note-1",
      text: "Other user edit",
      userId: "user-2",
      savedAt: 1,
    });
    const newerEditC = buildDraft({
      annotationId: "note-1",
      text: "Text C",
      userId: "user-1",
      savedAt: 2,
    });
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({
        entries: [draftA, otherOwnerDraft],
      }),
    );

    const readGate = Promise.withResolvers<void>();
    let held = false;
    const ownRefs = buildOwnResponse([
      buildAnnotationEntity("note-1", "Text A", {
        content: serverDoc("page-1", "Text A"),
        user_id: "user-1",
        tag_ids: [],
        updated_at: 200,
      }),
    ]);
    const client = await createClient({
      globalUIStorage,
      getOwnReferences: () => ownRefs,
      holdRead: () => {
        if (held) return;
        held = true;
        return readGate.promise;
      },
    });

    const loading = client.globalLogic.loadNotesForContentId("page-1", true);
    await expect.poll(() => held).toBe(true);
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({
        entries: [newerEditC],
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

    const raw = await localEntry(DRAFTS_KEY);
    const stored = (JSON.parse(raw!) as UnsavedAnnotationSavesStorage).entries;
    expect(stored).toHaveLength(2);
    expect(
      stored.find((entry) => entry.noteEntity.user_id === "user-1"),
    ).toMatchObject({
      annotationId: "note-1",
      savedAt: 2,
      noteEntity: { content: newerEditC.noteEntity.content },
    });
    expect(
      stored.find((entry) => entry.noteEntity.user_id === "user-1")
        ?.matchedServerUpdatedAt,
    ).toBeUndefined();
    expect(
      stored.find((entry) => entry.noteEntity.user_id === "user-2")
        ?.matchedServerUpdatedAt,
    ).toBeUndefined();
  });

  it("clears a create backup and keeps note count when raw own references include a legacy unsaved page flag", async () => {
    const createDraft: UnsavedAnnotationSaveEntry = {
      ...buildDraft({ annotationId: "note-1", text: "Upgraded 204 note" }),
      isUpdate: false,
    };
    const { localArea, localEntry } = createOutbox();
    const globalUIStorage = new GlobalUIStorage({ storage: localArea, locks });
    await Effect.runPromise(
      globalUIStorage.setUnsavedAnnotationSaves({ entries: [createDraft] }),
    );
    const legacyUnsavedPage = {
      ...buildPageEntity("page-1"),
      unsaved: true,
    };
    const ownRefs: ContentReferences = {
      contentEntities: [
        buildAnnotationEntity("note-1", "Upgraded 204 note", {
          content: serverDoc("page-1", "Upgraded 204 note"),
          user_id: "user-1",
          tag_ids: [],
          updated_at: 200,
        }),
        legacyUnsavedPage,
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
        "note-1": { contentEntityIds: [{ id: "page-1" }], tagIds: [] },
      },
    };
    const client = await createClient({
      globalUIStorage,
      getOwnReferences: () => ownRefs,
    });
    client.globalLogic.addContentEntitiesToCache([
      { ...buildPageEntity("page-1"), unsaved: false },
    ]);
    client.globalLogic.setCurrentContentEntity("page-1");
    const sidebarNotes = new SidebarCurrentPageNotesLogic({
      globalReader: client.globalLogic.reader,
    });
    onTestFinished(() => sidebarNotes.cleanup());
    await sidebarNotes.initialize();

    await client.globalLogic.loadNotesForContentId("page-1", true);

    expect(
      client.globalLogic.state.contentEntities["page-1"],
    ).not.toMatchObject({ unsaved: true });
    expect(
      client.globalLogic.state.contentEntities["note-1"],
    ).not.toHaveProperty("localSaveFailed");
    expect(sidebarNotes.state.noteCount).toBe(1);
    expect(selectIsCurrentPageSaved(client.globalLogic.state)).toBe(true);
    const raw = await localEntry(DRAFTS_KEY);
    expect(
      raw ? (JSON.parse(raw) as UnsavedAnnotationSavesStorage).entries : [],
    ).toEqual([]);
  });
});
