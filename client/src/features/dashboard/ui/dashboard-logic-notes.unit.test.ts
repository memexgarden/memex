// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { SelectorEntity } from "@app/common/features/page-interactions/types";
import {
  buildAnnotationEntity,
  buildPageEntity,
} from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { getDashboardRouteVisibility } from "./state/use-dashboard-route-visibility";
import { setupDashboardLogicTest } from "./test-dashboard-logic";

const page = buildPageEntity("Memex_(computer)");
const otherPage = buildPageEntity("As_We_May_Think");
const selector = {
  id: "selector-1",
  type: "selector",
  selector_type: "text_selector",
  target_id: page.id,
  quote: "a device in which an individual stores all his books",
  created_at: 1,
  updated_at: 1,
} as SelectorEntity;

function notesState(logic: { state: Record<string, unknown> }) {
  const {
    showNotes,
    showSettings,
    activeRoute,
    selectedContentId,
    notesContentStack,
    notesSourceContextByContentEntityId,
    notesForceLoadRequestKeyByContentEntityId,
    initialEditNoteId,
    initialNotesSidebarSection,
  } = logic.state;
  return {
    showNotes,
    showSettings,
    activeRoute,
    selectedContentId,
    notesContentStack,
    notesSourceContextByContentEntityId,
    notesForceLoadRequestKeyByContentEntityId,
    initialEditNoteId,
    initialNotesSidebarSection,
  };
}

/** The notes panel of the sidebar, and the content whose notes it shows. */
async function setupSidebarNotes() {
  const { logic, globalLogic } = await setupDashboardLogicTest({
    inputs: { context: "sidebar" },
  });
  const openPage = (id: string | undefined) =>
    globalLogic.setCurrentContentEntity(id);
  openPage(page.id);
  const shown = () => {
    const { selectedNotesContentId: id = "" } = getDashboardRouteVisibility({
      dashboardContext: "sidebar",
      props: {},
      state: logic.state,
      currentContentEntityId: globalLogic.state.currentContentEntity,
      deviceInfo: {},
    } as Parameters<typeof getDashboardRouteVisibility>[0]);
    return {
      id,
      source: logic.state.notesSourceContextByContentEntityId[id],
      reloads: logic.state.notesForceLoadRequestKeyByContentEntityId[id],
    };
  };
  return { logic, globalLogic, openPage, shown };
}

describe("The notes of the open page in the sidebar", () => {
  it("shows the page under its new ID when the server stores it under another one", async () => {
    const { logic, openPage, shown } = await setupSidebarNotes();
    logic.showNotesForDashboardRequest({});
    expect(shown().id).toBe(page.id);

    openPage("stored-page-id");

    expect(shown().id).toBe("stored-page-id");
  });

  it("goes back from the replies to the page under its new ID", async () => {
    const { logic, openPage, shown } = await setupSidebarNotes();
    logic.showNotesForDashboardRequest({});
    logic.openNestedNotes("note-1");

    openPage("stored-page-id");

    expect(shown().id).toBe("note-1");
    logic.navigateBackFromNotes();
    expect(shown().id).toBe("stored-page-id");
  });

  it("follows the page when the request names it by another of its IDs", async () => {
    const { logic, globalLogic, openPage, shown } = await setupSidebarNotes();
    globalLogic.addContentEntitiesToCache([
      { ...page, external_id: "en.wikipedia.org--wiki--Memex" },
    ]);
    logic.showNotesForDashboardRequest({
      contentEntityId: "en.wikipedia.org--wiki--Memex",
      sourceContext: { sharedResourceId: "shared-1" },
    });
    expect(shown()).toMatchObject({
      id: page.id,
      source: { sharedResourceId: "shared-1" },
    });

    openPage("stored-page-id");
    expect(shown().id).toBe("stored-page-id");
  });

  it("keeps the chosen source and the waiting reload of a page with a new ID, but not for the next page", async () => {
    const { logic, globalLogic, openPage, shown } = await setupSidebarNotes();
    const note = buildAnnotationEntity("note-1", "Bush describes the memex", {
      reference_content_ids: [page.id],
    });
    globalLogic.addContentEntitiesToCache([page, note]);
    logic.updateNotesSourceContext(page.id, { sharedResourceId: "shared-1" });
    logic.showNotesForDashboardRequest({ contentEntityId: note.id });

    openPage("stored-page-id");
    logic.navigateBackFromNotes();
    expect(shown()).toEqual({
      id: "stored-page-id",
      source: { sharedResourceId: "shared-1" },
      reloads: 1,
    });

    openPage(undefined);
    openPage(otherPage.id);
    expect(shown()).toEqual({ id: otherPage.id });
  });

  it("stays on a search result when the page changes", async () => {
    const { logic, openPage, shown } = await setupSidebarNotes();
    logic.showNotesForDashboardRequest({ contentEntityId: otherPage.id });

    openPage("stored-page-id");

    expect(shown().id).toBe(otherPage.id);
  });
});

describe("DashboardLogic notes requests", () => {
  it("opens the notes of a page on the page alone", async () => {
    const { logic, globalLogic } = await setupDashboardLogicTest();
    globalLogic.addContentEntitiesToCache([page]);

    expect(notesState(logic)).toEqual({
      showNotes: false,
      showSettings: false,
      activeRoute: "search",
      selectedContentId: undefined,
      notesContentStack: [],
      notesSourceContextByContentEntityId: {},
      notesForceLoadRequestKeyByContentEntityId: {},
      initialEditNoteId: undefined,
      initialNotesSidebarSection: undefined,
    });

    logic.showNotesForDashboardRequest({
      contentEntityId: page.id,
      initialEditNoteId: "note-9",
      initialSidebarSection: "notes",
      sourceContext: { sharedResourceId: "shared-1" },
    });

    expect(notesState(logic)).toEqual({
      showNotes: true,
      showSettings: false,
      activeRoute: "notes",
      selectedContentId: page.id,
      notesContentStack: [page.id],
      notesSourceContextByContentEntityId: {
        [page.id]: { sharedResourceId: "shared-1" },
      },
      notesForceLoadRequestKeyByContentEntityId: {},
      initialEditNoteId: "note-9",
      initialNotesSidebarSection: "notes",
    });
  });

  it("opens a note on top of the page that its cached references name, and reloads that page", async () => {
    const { logic, globalLogic } = await setupDashboardLogicTest();
    const note = buildAnnotationEntity("note-1", "Bush describes the memex");
    globalLogic.addContentEntitiesAndReferencesToCache({
      entities: [page, note],
      referencesByContentEntityId: {
        [note.id]: { contentEntityIds: [{ id: page.id }], tagIds: [] },
      },
    });

    logic.showNotesForDashboardRequest({ contentEntityId: note.id });
    logic.showNotesForDashboardRequest({ contentEntityId: note.id });

    expect(notesState(logic)).toMatchObject({
      selectedContentId: note.id,
      notesContentStack: [page.id, note.id],
      notesForceLoadRequestKeyByContentEntityId: { [page.id]: 2 },
    });
  });

  it("finds the page of a note through its highlight and through a parent note", async () => {
    const { logic, globalLogic } = await setupDashboardLogicTest();
    const highlightNote = buildAnnotationEntity("note-1", "On the highlight");
    const reply = buildAnnotationEntity("note-2", "A comment on the note");
    globalLogic.addContentEntitiesAndReferencesToCache({
      entities: [page, selector, highlightNote, reply],
      referencesByContentEntityId: {
        [highlightNote.id]: {
          contentEntityIds: [{ id: selector.id }],
          tagIds: [],
        },
        [reply.id]: {
          contentEntityIds: [{ id: highlightNote.id }],
          tagIds: [],
        },
      },
    });

    logic.showNotesForDashboardRequest({ contentEntityId: highlightNote.id });
    expect(logic.state.notesContentStack).toEqual([page.id, highlightNote.id]);

    logic.showNotesForDashboardRequest({ contentEntityId: reply.id });
    expect(logic.state.notesContentStack).toEqual([page.id, reply.id]);
  });

  it("uses the reference ids of the note when the cache has no references for it", async () => {
    const { logic, globalLogic } = await setupDashboardLogicTest();
    const note = buildAnnotationEntity("note-1", "Bush describes the memex", {
      reference_content_ids: ["missing-entity", otherPage.id],
    });
    globalLogic.addContentEntitiesToCache([otherPage, note]);

    logic.showNotesForDashboardRequest({ contentEntityId: note.id });

    expect(logic.state.notesContentStack).toEqual([otherPage.id, note.id]);
  });

  it("skips reply references and opens a note with no root reference on its own", async () => {
    const { logic, globalLogic } = await setupDashboardLogicTest();
    const note = buildAnnotationEntity("note-1", "First note");
    const loopNote = buildAnnotationEntity("note-2", "Second note");
    globalLogic.addContentEntitiesAndReferencesToCache({
      entities: [page, note, loopNote],
      referencesByContentEntityId: {
        [note.id]: {
          contentEntityIds: [
            { id: page.id, type: "reply" },
            { id: loopNote.id },
          ],
          tagIds: [],
        },
        [loopNote.id]: { contentEntityIds: [{ id: note.id }], tagIds: [] },
      },
    });

    logic.showNotesForDashboardRequest({ contentEntityId: note.id });

    expect(notesState(logic)).toMatchObject({
      selectedContentId: note.id,
      notesContentStack: [note.id],
      notesForceLoadRequestKeyByContentEntityId: {},
    });
  });

  it("clears the last Notes selection when the next page is still resolving", async () => {
    const { logic, globalLogic, shown } = await setupSidebarNotes();
    logic.showNotesForDashboardRequest({});
    expect(shown().id).toBe(page.id);

    globalLogic.setExternalCurrentPage({
      url: otherPage.url ?? "",
      title: otherPage.title ?? "",
      getLatestPageContent: () => null,
      saveCurrentPage: async () => {},
    });
    globalLogic.setCurrentContentEntity(undefined);
    logic.showNotesForDashboardRequest({});
    expect(logic.state.selectedContentId).toBeUndefined();
    expect(logic.state.notesContentStack).toEqual([]);

    globalLogic.setCurrentContentEntity(otherPage.id);
    logic.showNotesForDashboardRequest({});
    expect(logic.state.selectedContentId).toBeUndefined();
    logic.openNestedNotes(selector.id);
    logic.navigateBackFromNotes();
    expect(shown().id).toBe(otherPage.id);
  });

  it("opens the notes route without content when no content is current", async () => {
    const { logic } = await setupDashboardLogicTest();

    logic.showNotesForDashboardRequest({
      initialEditNoteId: "note-3",
      initialSidebarSection: "namedEntities",
    });

    expect(notesState(logic)).toEqual({
      showNotes: true,
      showSettings: false,
      activeRoute: "notes",
      selectedContentId: undefined,
      notesContentStack: [],
      notesSourceContextByContentEntityId: {},
      notesForceLoadRequestKeyByContentEntityId: {},
      initialEditNoteId: "note-3",
      initialNotesSidebarSection: "namedEntities",
    });
  });
});
