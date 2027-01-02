// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import { selectIsCurrentPageSaved } from "@/features/dashboard/ui/action-bar/global-subscriptions";
import { setupGlobalUILogicTest } from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { SidebarCurrentPageNotesLogic } from "./sidebar-current-page-notes-logic";
import { shouldShowSidebarSavePageAction } from "./sidebar-display-state";
import { SidebarPageLocationLogic } from "./sidebar-page-location-logic";
import {
  ANNOTATION_ID,
  annotationEntity,
  PAGE_ID,
  USER_ID,
} from "./test-sidebar";

const PAGE_URL = "https://slatestarcodex.com/2014/07/30/meditations-on-moloch/";

async function setup() {
  const { globalLogic } = await setupGlobalUILogicTest();
  globalLogic.addContentEntitiesToCache([
    { id: PAGE_ID, type: "page", url: PAGE_URL, user_id: USER_ID },
  ] as never);
  globalLogic.setCurrentContentEntity(PAGE_ID);
  return globalLogic;
}

it("counts a note of the current page in the same step as the cache write", async () => {
  const globalLogic = await setup();
  const logic = new SidebarCurrentPageNotesLogic({
    globalReader: globalLogic.reader,
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  let changes = 0;
  logic.subscribe(() => {
    changes += 1;
  });
  expect(logic.state.noteCount).toBe(0);

  globalLogic.addContentEntitiesAndReferencesToCache({
    entities: [annotationEntity()],
    referencesByContentEntityId: {
      [PAGE_ID]: { contentEntityIds: [{ id: ANNOTATION_ID }], tagIds: [] },
    },
  } as never);
  expect(logic.state).toMatchObject({
    noteCount: 1,
    personalCount: 1,
    personalLabel: "1",
  });
  const changesAfterNote = changes;

  globalLogic.setSidebarOpen(true);
  globalLogic.addContentEntitiesToCache([
    { id: "other-page", type: "page", url: "https://example.com/" },
  ] as never);
  expect(changes).toBe(changesAfterNote);
});

it("follows the page that the app reports, then its own document again", async () => {
  const globalLogic = await setup();
  const logic = new SidebarPageLocationLogic({
    globalReader: globalLogic.reader,
    initialInputs: {},
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  expect(logic.state.pageHref).toBe(window.location.href);

  globalLogic.setExternalCurrentPage({
    url: PAGE_URL,
    title: "Meditations on Moloch",
    getLatestPageContent: () => null,
    saveCurrentPage: async () => {},
  });
  globalLogic.setCurrentContentEntity(undefined);
  expect(logic.state).toMatchObject({
    pageHref: PAGE_URL,
    documentTitle: "Meditations on Moloch",
    isContentViewerRoute: false,
  });

  globalLogic.setExternalCurrentPage(null);
  globalLogic.setCurrentContentEntity(PAGE_ID);
  expect(logic.state.pageHref).toBe(window.location.href);
});

it("shows the save button on content viewer routes for PDFs", () => {
  expect(
    shouldShowSidebarSavePageAction({
      isContentViewerRoute: true,
      contentType: "pdf",
    }),
  ).toBe(true);
  expect(
    shouldShowSidebarSavePageAction({
      isContentViewerRoute: true,
      contentType: "web",
    }),
  ).toBe(false);
  expect(
    shouldShowSidebarSavePageAction({
      isContentViewerRoute: false,
      contentType: "web",
    }),
  ).toBe(true);
});

it("does not count a failed local note as saved or in the current page note count", async () => {
  const { globalLogic } = await setupGlobalUILogicTest();
  globalLogic.addContentEntitiesToCache([
    {
      id: "pdf-unsaved",
      type: "pdf",
      url: "file:///paper.pdf",
      user_id: USER_ID,
      unsaved: true,
    },
  ] as never);
  globalLogic.setCurrentContentEntity("pdf-unsaved");
  const logic = new SidebarCurrentPageNotesLogic({
    globalReader: globalLogic.reader,
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();

  globalLogic.addContentEntitiesAndReferencesToCache({
    entities: [{ ...annotationEntity(), localSaveFailed: true }],
    referencesByContentEntityId: {
      "pdf-unsaved": { contentEntityIds: [{ id: ANNOTATION_ID }], tagIds: [] },
    },
  } as never);

  expect(selectIsCurrentPageSaved(globalLogic.state)).toBe(false);
  expect(logic.state).toMatchObject({
    noteCount: 0,
    personalCount: 0,
    personalLabel: null,
  });
});
