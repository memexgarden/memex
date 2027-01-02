// @vitest-environment happy-dom
import { locks } from "node:worker_threads";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import type { JSONContent } from "@tiptap/core";
import type {
  ContentReferences,
  SelectorEntity,
} from "@app/common/features/page-interactions/types";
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

const EMPTY_REFS: ContentReferences = { contentEntities: [], tagEntities: [] };

const content: JSONContent = {
  type: "doc",
  content: [
    { type: "memex-reference", attrs: { contentId: "highlight-1" } },
    { type: "paragraph", content: [{ type: "text", text: "My note" }] },
  ],
};
const page = { ...buildPageEntity("page-1"), unsaved: false };
const highlight = {
  id: "highlight-1",
  type: "selector",
  selector_type: "text_selector",
  target_id: "page-1",
  quote: "A passage",
} as SelectorEntity;
const savedNote = buildAnnotationEntity("note-1", "My note", {
  content,
  user_id: "user-1",
  tag_ids: [],
});

/** The backup that a reload finds before the save of the note removes it. */
const backup: UnsavedAnnotationSaveEntry = {
  annotationId: "note-1",
  targetContentId: "page-1",
  referenceCacheKey: "page-1",
  noteEntity: { ...savedNote, unsaved: true, localSaveFailed: true },
  relatedContentIds: ["highlight-1"],
  unsavedReferences: [
    { clientReferenceId: "page-1", entity: { ...page, unsaved: true } },
    { clientReferenceId: "highlight-1", entity: highlight },
  ],
  tag_ids: [],
  isUpdate: false,
  savedAt: 1,
};

async function loadNotes(linkedIds: string[], others: SelectorEntity[] = []) {
  const globalUIStorage = new GlobalUIStorage({
    storage: createOutbox().localArea,
    locks,
  });
  await Effect.runPromise(
    globalUIStorage.setUnsavedAnnotationSaves({ entries: [backup] }),
  );
  const { remoteInterface } = new GlobalUIBackgroundLogic({
    globalUIStorage,
  } as never);
  const { globalLogic } = await setupGlobalUILogicTest({
    initialUser: buildTestUser({ id: "user-1" }),
    remote: {
      pageInteractions: {
        getReferencesForContentId: async (req: { noteAuthorScope?: string }) =>
          req.noteAuthorScope === "shared"
            ? EMPTY_REFS
            : {
                contentEntities: [page, highlight, ...others, savedNote],
                tagEntities: [],
                rootReferenceIds: ["note-1"],
                referencesByContentEntityId: {
                  "page-1": {
                    contentEntityIds: [{ id: "note-1" }],
                    tagIds: [],
                  },
                  "note-1": {
                    contentEntityIds: linkedIds.map((id) => ({ id })),
                    tagIds: [],
                  },
                },
              },
      },
      globalUI: {
        getUnsavedAnnotationSaves: remoteInterface.getUnsavedAnnotationSaves,
        setUnsavedAnnotationSaves: remoteInterface.setUnsavedAnnotationSaves,
      },
    },
  });
  globalLogic.addContentEntitiesToCache([page]);
  globalLogic.setCurrentContentEntity("page-1");
  const sidebarNotes = new SidebarCurrentPageNotesLogic({
    globalReader: globalLogic.reader,
  });
  onTestFinished(() => sidebarNotes.cleanup());
  await sidebarNotes.initialize();
  await globalLogic.loadNotesForContentId("page-1", true);
  const stored =
    (await remoteInterface.getUnsavedAnnotationSaves()) as UnsavedAnnotationSavesStorage | null;
  return {
    noteCount: sidebarNotes.state.noteCount,
    backups: (stored?.entries ?? []).map((entry) => entry.annotationId),
    preservedIds: Object.keys(globalLogic.state.preservedLocalNoteDraftsById),
  };
}

it("counts a saved note on a highlight, although the server also links the page of the highlight", async () => {
  expect(await loadNotes(["page-1", "highlight-1"])).toEqual({
    noteCount: 1,
    backups: [],
    preservedIds: [],
  });
});

it("keeps the backup when the server links another highlight of the same page", async () => {
  const other = { ...highlight, id: "highlight-2", quote: "Another passage" };
  expect(
    await loadNotes(["page-1", "highlight-1", "highlight-2"], [other]),
  ).toEqual({ noteCount: 1, backups: ["note-1"], preservedIds: ["note-1"] });
});
